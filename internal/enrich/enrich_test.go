package enrich

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
)

// provider is a fake server that records its requests.
type provider struct {
	*httptest.Server
	mu   sync.Mutex
	reqs []*http.Request
}

func newProvider(t *testing.T, h http.HandlerFunc) *provider {
	t.Helper()
	p := &provider{}
	p.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		p.reqs = append(p.reqs, r)
		p.mu.Unlock()
		h(w, r)
	}))
	t.Cleanup(p.Close)
	return p
}

// byQuery returns the requests sorted by their parameter q: those to Google are
// sent at the same time.
func (p *provider) byQuery() []*http.Request {
	return slices.SortedStableFunc(slices.Values(p.requests()), func(a, b *http.Request) int {
		return strings.Compare(a.URL.Query().Get("q"), b.URL.Query().Get("q"))
	})
}

func (p *provider) requests() []*http.Request {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.reqs
}

func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func reply(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}
}

// hang waits until the client gives up.
func hang(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }

// drip sends valid JSON, but slowly and without end.
func drip(w http.ResponseWriter, r *http.Request) {
	_, _ = w.Write([]byte(`{"docs":[`))
	for r.Context().Err() == nil {
		_, _ = w.Write([]byte(" "))
		_ = http.NewResponseController(w).Flush()
		time.Sleep(10 * time.Millisecond)
	}
}

// gzipBomb sends 200 MB of spaces before a valid response.
func gzipBomb(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Accept-Encoding") != "gzip" {
		reply(200, olOne)(w, r) // fails the test
		return
	}
	w.Header().Set("Content-Encoding", "gzip")
	z := gzip.NewWriter(w)
	block := bytes.Repeat([]byte(" "), 1<<20)
	for range 200 {
		if _, err := z.Write(block); err != nil {
			return
		}
	}
	_, _ = z.Write([]byte(olOne))
	_ = z.Close()
}

const (
	olEmpty = `{"numFound":0,"docs":[]}`
	olOne   = `{"docs":[{"key":"/works/OL1W","title":"From OL"}]}`
	gbEmpty = `{"kind":"books#volumes","totalItems":0}`
	gbOne   = `{"totalItems":1,"items":[{"id":"g","volumeInfo":{"title":"From Google"}}]}`
)

func openLibraryFixture(t *testing.T) http.HandlerFunc {
	search, work := fixture(t, "openlibrary-search.json"), fixture(t, "openlibrary-work.json")
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search.json":
			reply(200, search)(w, r)
		case "/works/OL100001W.json":
			reply(200, work)(w, r)
		case "/works/OL100002W.json":
			reply(200, `{"description":"Plain text."}`)(w, r)
		default:
			reply(404, "")(w, r)
		}
	}
}

func TestOpenLibrary(t *testing.T) {
	ol := newProvider(t, openLibraryFixture(t))
	gb := newProvider(t, reply(200, gbEmpty))
	c := Client{OpenLibraryURL: ol.URL + "/", GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
	res, err := c.Search(context.Background(), Query{Title: " Bumi  Manusia ", Author: "Pramoedya", ISBN: "123"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := json.MarshalIndent(res, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	// The third is the first again; its description failed to load.
	want := `{
 "query": {
  "isbn": null,
  "title": "Bumi Manusia",
  "author": "Pramoedya"
 },
 "candidates": [
  {
   "source": "open_library",
   "source_id": "/books/OL200001M",
   "title": "Bumi Manusia",
   "authors": [
    "Pramoedya Ananta Toer"
   ],
   "description": "Novel pertama dari Tetralogi Buru.\n\nTerbit 1980.",
   "isbn": "9789799731234",
   "publisher": "Hasta Mitra",
   "published_year": 2005,
   "language": "id",
   "cover_image_url": "https://covers.openlibrary.org/b/id/240727-L.jpg",
   "tags": [
    "Fiction",
    "Indonesia"
   ]
  },
  {
   "source": "open_library",
   "source_id": "/works/OL100002W",
   "title": "Bumi Manusia: sebuah telaah",
   "authors": [],
   "description": "Plain text.",
   "isbn": null,
   "publisher": null,
   "published_year": 1999,
   "language": null,
   "cover_image_url": null,
   "tags": []
  }
 ]
}`
	if string(got) != want {
		t.Errorf("got %s", got)
	}
	if len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0].Error(), "OL100003W") {
		t.Errorf("warnings: %v", res.Warnings)
	}
	if len(gb.requests()) != 2 {
		t.Error("Google Books was not asked first")
	}
	for _, r := range ol.requests() {
		if ua := r.Header.Get("User-Agent"); ua != "book-metadata-client/1.0" {
			t.Errorf("User-Agent %q", ua)
		}
	}
	q := ol.requests()[0].URL.Query()
	if q.Get("title") != "Bumi Manusia" || q.Get("author") != "Pramoedya" || q.Get("limit") != "10" || q.Has("q") {
		t.Errorf("query %v", q)
	}
}

func TestOpenLibraryISBN(t *testing.T) {
	ol := newProvider(t, openLibraryFixture(t))
	c := Client{OpenLibraryURL: ol.URL}
	res, err := c.Search(context.Background(), Query{ISBN: "978-979-97312-3-4", Title: "ignored"})
	if err != nil {
		t.Fatal(err)
	}
	if q := ol.requests()[0].URL.Query(); q.Get("q") != "isbn:9789799731234" || q.Has("title") {
		t.Errorf("query %v", q)
	}
	if got := res.Candidates[0]; got.SourceID != "/books/OL200001M" || value(got.ISBN) != "9789799731234" {
		t.Errorf("got %+v", got)
	}

	// If the edition is another one, its details are not used.
	res, err = c.Search(context.Background(), Query{ISBN: "9780306406157"})
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Candidates[0]; got.SourceID != "/works/OL100001W" || got.Publisher != nil || value(got.ISBN) != "9780306406157" {
		t.Errorf("got %+v", got)
	}
}

// The title of a file often has a subtitle, which Open Library does not search,
// and some of its books have no author.
func TestOpenLibrarySimplifiedSearch(t *testing.T) {
	type query struct{ title, author string }
	for _, tt := range []struct {
		title, author string
		want          []query // the last one finds a book
	}{
		{"Sapiens: A Brief History of Humankind", "Harari", []query{
			{"Sapiens A Brief History of Humankind", "Harari"}, {"Sapiens", "Harari"}}},
		{"Clean Code - A Handbook (2008)", "Martin", []query{
			{"Clean Code A Handbook 2008", "Martin"}, {"Clean Code", "Martin"}}},
		{"Aljabar Linear [Edisi 9]", "", []query{{"Aljabar Linear Edisi 9", ""}, {"Aljabar Linear", ""}}},
		{"三体（全集）", "刘慈欣", []query{{"三体（全集）", "刘慈欣"}, {"三体", "刘慈欣"}}},
		{"Sapiens：A Brief History", "Harari", []query{{"Sapiens：A Brief History", "Harari"}, {"Sapiens", "Harari"}}},
		{"Sapiens—A Brief History", "Harari", []query{{"Sapiens—A Brief History", "Harari"}, {"Sapiens", "Harari"}}},
		// The first part may be the author.
		{"Andrea Hirata - Laskar Pelangi (2005)", "", []query{
			{"Andrea Hirata Laskar Pelangi 2005", ""}, {"Andrea Hirata Laskar Pelangi", ""}}},
		{"Andrea Hirata - Laskar Pelangi", "andrea hirata", []query{
			{"Andrea Hirata Laskar Pelangi", "andrea hirata"}, {"Andrea Hirata Laskar Pelangi", ""}}},
		{"Filosofi Teras", "Manampiring", []query{{"Filosofi Teras", "Manampiring"}, {"Filosofi Teras", ""}}},
		{"Filosofi Teras: Filsafat", "Manampiring", []query{
			{"Filosofi Teras Filsafat", "Manampiring"}, {"Filosofi Teras", "Manampiring"}, {"Filosofi Teras", ""}}},
		// Not "Sapiens" alone, by anybody.
		{"Sapiens: A Brief History", "Nobody", []query{
			{"Sapiens A Brief History", "Nobody"}, {"Sapiens", "Nobody"}, {"Sapiens A Brief History", ""}}},
	} {
		var asked []query
		ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/search.json" {
				reply(404, "")(w, r)
				return
			}
			asked = append(asked, query{r.URL.Query().Get("title"), r.URL.Query().Get("author")})
			if len(asked) < len(tt.want) {
				reply(200, olEmpty)(w, r)
			} else {
				reply(200, olOne)(w, r)
			}
		})
		c := Client{OpenLibraryURL: ol.URL}
		res, err := c.Search(context.Background(), Query{Title: tt.title, Author: tt.author})
		if err != nil || len(res.Candidates) != 1 || !reflect.DeepEqual(asked, tt.want) {
			t.Errorf("%s: asked %q, want %q; %d candidates, %v", tt.title, asked, tt.want, len(res.Candidates), err)
		}
		last := tt.want[len(tt.want)-1]
		if searchWords(value(res.Query.Title)) != last.title || value(res.Query.Author) != last.author {
			t.Errorf("%s: query %q by %q, want the one that found it: %q", tt.title, value(res.Query.Title), value(res.Query.Author), last)
		}
	}
}

func TestOpenLibraryNothingFound(t *testing.T) {
	for _, tt := range []struct {
		query    Query
		requests int
	}{
		{Query{ISBN: "9780306406157", Title: "Two words: more", Author: "A"}, 1},
		{Query{Title: "Dune"}, 1},
		{Query{Title: "Dune", Author: "A"}, 1},
		{Query{Title: "Ayat-Ayat Cinta"}, 1},
		{Query{Title: "Go: Panduan Lengkap"}, 1}, // not all books with "Go" in the title
		{Query{Title: "Andrea Hirata - Laskar Pelangi"}, 1},
		{Query{Title: "Andrea Hirata—Laskar Pelangi"}, 1},
		{Query{Title: "Andrea Hirata - Laskar Pelangi", Author: "-"}, 1}, // no author either
		{Query{Title: "Laskar Pelangi (!)"}, 1},                          // the same words
		{Query{Title: "Laskar Pelangi", Author: "?"}, 1},
		{Query{Title: "Perang 1945–1949", Author: "A"}, 2},
		{Query{Title: "(500) Days"}, 1},
		{Query{Title: "Two words: more", Author: "A"}, 3},
	} {
		ol := newProvider(t, reply(200, olEmpty))
		c := Client{OpenLibraryURL: ol.URL}
		res, err := c.Search(context.Background(), tt.query)
		if err != nil || len(res.Candidates) != 0 || len(ol.requests()) != tt.requests {
			t.Errorf("%+v: %d requests, want %d; %d candidates, %v", tt.query, len(ol.requests()), tt.requests, len(res.Candidates), err)
		}
		if value(res.Query.Title) != tt.query.Title || value(res.Query.Author) != tt.query.Author {
			t.Errorf("%+v: query %q by %q, want the original", tt.query, value(res.Query.Title), value(res.Query.Author))
		}
	}
}

// A provider whose second search fails counts as failed: "not found" could be wrong.
func TestSecondSearchFails(t *testing.T) {
	firstEmpty := func(empty string) http.HandlerFunc {
		first := true
		return func(w http.ResponseWriter, r *http.Request) {
			if first {
				first = false
				reply(200, empty)(w, r)
				return
			}
			reply(500, "")(w, r)
		}
	}
	plainFails := func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Query().Get("q"), ":") {
			reply(200, gbEmpty)(w, r)
		} else {
			reply(500, "")(w, r)
		}
	}
	for name, tt := range map[string]struct {
		key     config.Secret
		gb      http.HandlerFunc
		wantErr error
		want    int // candidates
		gbCalls int
	}{
		"no key":              {"", reply(200, gbOne), ErrUnavailable, 0, 0},
		"Google fails":        {"secret-key", reply(500, ""), ErrUnavailable, 0, 2},
		"Google fails second": {"secret-key", plainFails, ErrUnavailable, 0, 2},
		"Google finds none":   {"secret-key", reply(200, gbEmpty), nil, 0, 2},
	} {
		t.Run(name, func(t *testing.T) {
			ol, gb := newProvider(t, firstEmpty(olEmpty)), newProvider(t, tt.gb)
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: tt.key}
			res, err := c.Search(context.Background(), Query{Title: "Sapiens: A Brief History", Author: "Harari"})
			if !errors.Is(err, tt.wantErr) || len(res.Candidates) != tt.want {
				t.Errorf("%d candidates, err %v; want %d, %v", len(res.Candidates), err, tt.want, tt.wantErr)
			}
			if err == nil && len(res.Warnings) != 1 {
				t.Errorf("warnings %v, want one", res.Warnings)
			}
			if o, g := len(ol.requests()), len(gb.requests()); o != 2 || g != tt.gbCalls {
				t.Errorf("%d requests to Open Library, %d to Google; want 2, %d", o, g, tt.gbCalls)
			}
		})
	}
}

// Without the author, Open Library finds other books of the same name. They must
// not be shown.
func TestOpenLibraryOtherAuthors(t *testing.T) {
	const (
		other     = `{"key":"/works/OL1W","title":"Perahu Kertas","author_name":["Sapardi Djoko Damono"]}`
		anonymous = `{"key":"/works/OL2W","title":"Perahu Kertas"}`
	)
	query := Query{Title: "Perahu Kertas: Novel", Author: "Dee Lestari"}
	for _, tt := range []struct {
		docs, wantID, wantTitle, wantAuthor string
	}{
		{other, "", "Perahu Kertas: Novel", "Dee Lestari"},
		{other + "," + anonymous, "/works/OL2W", "Perahu Kertas", ""},
	} {
		var descriptions []string
		ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path != "/search.json":
				descriptions = append(descriptions, r.URL.Path)
				reply(200, `{}`)(w, r)
			case r.URL.Query().Has("author"):
				reply(200, olEmpty)(w, r)
			default:
				reply(200, `{"docs":[`+tt.docs+`]}`)(w, r)
			}
		})
		c := Client{OpenLibraryURL: ol.URL}
		res, err := c.Search(context.Background(), query)
		id := ""
		if len(res.Candidates) == 1 {
			id = res.Candidates[0].SourceID
		}
		if err != nil || len(res.Warnings) != 0 || len(res.Candidates) > 1 || id != tt.wantID {
			t.Errorf("got %+v, %v; want only %s", res, err, tt.wantID)
		}
		if value(res.Query.Title) != tt.wantTitle || value(res.Query.Author) != tt.wantAuthor {
			t.Errorf("query %q by %q, want %q by %q", value(res.Query.Title), value(res.Query.Author), tt.wantTitle, tt.wantAuthor)
		}
		for _, path := range descriptions {
			if path != "/works/OL2W.json" {
				t.Errorf("asked for the description of a dropped book: %s", path)
			}
		}
	}

	ol := newProvider(t, reply(200, `{"docs":[`+other+`]}`))
	c := Client{OpenLibraryURL: ol.URL}
	found, _, err := c.queryOpenLibrary(context.Background(), olAttempt{search{title: "Perahu Kertas"}, true})
	if err != nil || len(found) != 0 {
		t.Errorf("got %+v, %v", found, err)
	}
}

// The time limits are for all searches together.
func TestSimplifiedSearchTimeout(t *testing.T) {
	slow := func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("title") == "Two words more" {
			reply(200, olEmpty)(w, r)
			return
		}
		hang(w, r)
	}
	query := Query{Title: "Two words: more", Author: "A"}
	for _, key := range []config.Secret{"", "secret-key"} {
		ol, gb := newProvider(t, slow), newProvider(t, reply(200, gbEmpty))
		c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: key, total: 500 * time.Millisecond}
		start := time.Now()
		res, err := c.Search(context.Background(), query)
		if took := time.Since(start); took > 5*time.Second {
			t.Errorf("key %v: took %s", key != "", took)
		}
		if len(ol.requests()) != 2 {
			t.Errorf("key %v: %d requests to Open Library, want 2", key != "", len(ol.requests()))
		}
		if key == "" {
			if !errors.Is(err, ErrUnavailable) || !errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("no key: err %v", err)
			}
		} else if err != nil || len(res.Warnings) != 1 || !errors.Is(res.Warnings[0], context.DeadlineExceeded) {
			t.Errorf("warnings %v, err %v", res.Warnings, err)
		}
	}
}

func TestGoogleBooks(t *testing.T) {
	ol := newProvider(t, reply(200, olEmpty))
	gb := newProvider(t, reply(200, fixture(t, "googlebooks.json")))
	c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
	res, err := c.Search(context.Background(), Query{ISBN: "0-13-449432-6"})
	if err != nil || len(res.Warnings) > 0 {
		t.Fatal(err, res.Warnings)
	}
	str := func(s string) *string { return &s }
	year := 2017
	want := []Candidate{
		{
			Source: GoogleBooks, SourceID: "aaaaaaaaaaaa", Title: str("Clean Architecture"), Authors: []string{"Robert C. Martin"},
			Description: str("Practical solutions & rules.\nFor x < y."), ISBN: str("9780134494326"), Publisher: str("Prentice Hall"),
			PublishedYear: &year, Language: str("en"), Tags: []string{"Computers", "Software Development"},
			subtitle:      "A Craftsman's Guide to Software Structure and Design",
			CoverImageURL: str("https://books.google.com/books/content?id=aaaaaaaaaaaa&img=1&printsec=frontcover&source=gbs_api&zoom=1"),
		},
		{Source: GoogleBooks, SourceID: "cccccccccccc", Title: str("Old Scan"), Authors: []string{}, Tags: []string{}},
	}
	if !reflect.DeepEqual(res.Candidates, want) {
		got, _ := json.MarshalIndent(res.Candidates, "", " ")
		t.Errorf("got %s", got)
	}
	// The plain query is cancelled once this one has an answer, perhaps before it
	// is sent.
	byISBN := 0
	for _, r := range gb.requests() {
		switch q := r.URL.Query().Get("q"); {
		case q == "isbn:9780134494326":
			byISBN++
		case q != "9780134494326":
			t.Errorf("query %q", q)
		}
		if r.URL.Path != "/books/v1/volumes" {
			t.Errorf("request %s", r.URL)
		}
		if r.Header.Get("X-Goog-Api-Key") != "secret-key" || strings.Contains(r.URL.String(), "secret") {
			t.Error("API key not only in the header")
		}
	}
	if byISBN != 1 {
		t.Errorf("%d requests with isbn:, want 1", byISBN)
	}

	res, err = c.Search(context.Background(), Query{Title: "Clean", Author: "Martin"})
	if err != nil || len(res.Candidates) != 3 || value(res.Candidates[1].Language) != "pt-BR" {
		t.Errorf("by title: %+v, %v", res, err)
	}
}

func TestFallback(t *testing.T) {
	quota := reply(429, fixture(t, "google-quota.json"))
	tests := map[string]struct {
		gb, ol   http.HandlerFunc
		want     string // title of the only candidate
		err      error
		warnings int
		olCalls  int // searches
	}{
		"found":                {reply(200, gbOne), reply(500, ""), "From Google", nil, 0, 0},
		"empty":                {reply(200, gbEmpty), reply(200, olOne), "From OL", nil, 0, 1},
		"quota":                {quota, reply(200, olOne), "From OL", nil, 1, 1},
		"not JSON":             {reply(200, "<html>"), reply(200, olOne), "From OL", nil, 1, 1},
		"no items":             {reply(200, `{}`), reply(200, olOne), "From OL", nil, 1, 1},
		"timeout":              {hang, reply(200, olOne), "From OL", nil, 1, 1},
		"only useless results": {reply(200, `{"items":[{"id":"g"}]}`), reply(200, olOne), "From OL", nil, 0, 1},
		"both empty":           {reply(200, gbEmpty), reply(200, olEmpty), "", nil, 0, 1},
		"error, then empty":    {reply(500, ""), reply(200, olEmpty), "", nil, 1, 1},
		"empty, then error":    {reply(200, gbEmpty), reply(503, ""), "", nil, 1, 1},
		"both errors":          {quota, reply(500, ""), "", ErrUnavailable, 0, 1},
		"both timeouts":        {hang, hang, "", ErrUnavailable, 0, 1},
		"docs is no list":      {quota, reply(200, `{"docs":{"key":"/works/OL1W"}}`), "", ErrUnavailable, 0, 1},
		"docs is null":         {quota, reply(200, `{"docs":null}`), "", ErrUnavailable, 0, 1},
		"other JSON":           {quota, reply(200, `{"error":"x"}`), "", ErrUnavailable, 0, 1},
		"too large":            {reply(200, strings.Repeat(" ", maxResponse)+gbOne), reply(200, olOne), "From OL", nil, 1, 1},
		"never ending":         {drip, reply(200, olOne), "From OL", nil, 1, 1},
		"gzip bomb":            {gzipBomb, reply(200, olOne), "From OL", nil, 1, 1},
		"redirect loop":        {http.RedirectHandler("/books/v1/volumes", http.StatusFound).ServeHTTP, reply(200, olOne), "From OL", nil, 1, 1},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var olCalls atomic.Int32
			ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/works/") {
					reply(200, `{}`)(w, r)
					return
				}
				olCalls.Add(1)
				tt.ol(w, r)
			})
			gb := newProvider(t, tt.gb)
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
			if strings.Contains(name, "timeout") || name == "never ending" {
				c.google, c.total = 200*time.Millisecond, time.Second
			}
			start := time.Now()
			res, err := c.Search(context.Background(), Query{Title: "x"})
			if d := time.Since(start); d > totalTimeout {
				t.Errorf("took %v", d)
			}
			if !errors.Is(err, tt.err) {
				t.Fatalf("err = %v, want %v", err, tt.err)
			}
			title := ""
			if len(res.Candidates) > 0 {
				title = *res.Candidates[0].Title
			}
			if title != tt.want || len(res.Warnings) != tt.warnings || int(olCalls.Load()) != tt.olCalls {
				t.Errorf("title %q, warnings %v, %d searches in Open Library", title, res.Warnings, olCalls.Load())
			}
			if err == nil && res.Candidates == nil {
				t.Error("candidates are nil, which is null in JSON")
			}
		})
	}
}

// The real limits: 5 seconds in total although every provider hangs.
func TestTotalTimeout(t *testing.T) {
	for key, requests := range map[config.Secret]int{"secret-key": 3, "": 1} {
		t.Run(fmt.Sprintf("%d requests", requests), func(t *testing.T) {
			t.Parallel()
			p := newProvider(t, hang)
			c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL, GoogleAPIKey: key}
			start := time.Now()
			_, err := c.Search(context.Background(), Query{Title: "x"})
			if d := time.Since(start); !errors.Is(err, ErrUnavailable) || d < 4*time.Second || d > 6*time.Second {
				t.Errorf("%v after %v", err, d)
			}
			if n := len(p.requests()); n != requests {
				t.Errorf("%d requests, want %d", n, requests)
			}
		})
	}
}

func TestWithoutGoogleKey(t *testing.T) {
	for name, tt := range map[string]struct {
		ol         http.HandlerFunc
		candidates int
		err        error
	}{
		"found": {reply(200, olOne), 1, nil},
		"empty": {reply(200, olEmpty), 0, nil},
		"error": {reply(503, ""), 0, ErrUnavailable},
	} {
		t.Run(name, func(t *testing.T) {
			ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/works/") {
					reply(200, `{}`)(w, r)
					return
				}
				tt.ol(w, r)
			})
			gb := newProvider(t, reply(200, gbOne))
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL}
			res, err := c.Search(context.Background(), Query{Title: "x"})
			if !errors.Is(err, tt.err) || len(res.Candidates) != tt.candidates || len(res.Warnings) != 0 {
				t.Errorf("got %+v, %v", res, err)
			}
			if err != nil && strings.Contains(err.Error(), string(GoogleBooks)) {
				t.Errorf("the error mentions a provider that is not active: %v", err)
			}
			if len(gb.requests()) != 0 {
				t.Error("Google Books was asked without a key")
			}
		})
	}
}

// Whatever Google Books answers, the key is only in the request header.
func TestGoogleKeyIsNotLeaked(t *testing.T) {
	const key = "s3cr3t-key"
	echo := func(w http.ResponseWriter, r *http.Request) {
		reply(400, `{"error":{"message":"API key not valid: `+r.Header.Get("X-Goog-Api-Key")+`"}}`)(w, r)
	}
	redirect := func(target string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", strings.ReplaceAll(target, "KEY", key))
			w.WriteHeader(http.StatusFound)
		}
	}
	other := newProvider(t, echo)
	for name, tt := range map[string]struct {
		key config.Secret
		gb  http.HandlerFunc
	}{
		"rejected":                 {key, echo},
		"not JSON":                 {key, reply(200, key)},
		"closed":                   {key, func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) }},
		"timeout":                  {key, hang},
		"redirect":                 {key, http.RedirectHandler(other.URL+"/x", http.StatusFound).ServeHTTP},
		"key in the redirect path": {key, redirect("http://other.example/KEY?key=KEY")},
		"key as redirect user":     {key, redirect("http://KEY@other.example/")},
		"key as redirect password": {key, redirect("http://u:KEY@other.example/")},
		"key as redirect host":     {key, redirect("http://KEY.example/")},
		"key in a broken redirect": {key, redirect("http://%zz/KEY")},
		"redirect loop with key":   {key, redirect("/KEY")},
		"malformed response": {key, func(w http.ResponseWriter, _ *http.Request) {
			conn, _, err := http.NewResponseController(w).Hijack()
			if err == nil {
				_, _ = conn.Write([]byte(key + "\r\n\r\n"))
				_ = conn.Close()
			}
		}},
		"escaped key":    {key + "/+", redirect("http://other.example/?k=" + url.QueryEscape(key+"/+"))},
		"invalid header": {key + "\n" + key, echo},
	} {
		t.Run(name, func(t *testing.T) {
			ol, gb := newProvider(t, reply(500, "")), newProvider(t, tt.gb)
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: tt.key, total: 300 * time.Millisecond}
			_, err := c.Search(context.Background(), Query{Title: "x"})
			if !errors.Is(err, ErrUnavailable) || !strings.Contains(err.Error(), string(GoogleBooks)) {
				t.Fatalf("err = %v", err)
			}
			var log bytes.Buffer
			slog.New(slog.NewJSONHandler(&log, nil)).Info("x", "err", err, "client", c)
			out := fmt.Sprintf("%v %+v %+v %#v", err, err, c, c) + log.String()
			for _, r := range gb.requests()[:min(1, len(gb.requests()))] { // later ones follow its redirect
				out += r.URL.String()
			}
			if strings.Contains(out, "s3cr3t") {
				t.Errorf("leaked: %s", out)
			}
		})
	}
	if len(other.requests()) != 0 {
		t.Error("the redirect to another host was followed")
	}
}

func TestSlowDescription(t *testing.T) {
	ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search.json" {
			hang(w, r)
			return
		}
		reply(200, olOne)(w, r)
	})
	c := Client{OpenLibraryURL: ol.URL, total: 300 * time.Millisecond}
	res, err := c.Search(context.Background(), Query{Title: "x"})
	if err != nil || len(res.Candidates) != 1 || len(res.Warnings) != 1 {
		t.Errorf("got %+v, %v", res, err)
	}
}

func TestContext(t *testing.T) {
	p := newProvider(t, hang)
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL, GoogleAPIKey: "secret-key"}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := c.Search(ctx, Query{Title: "x"}); !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, ErrUnavailable) {
		t.Errorf("err = %v", err)
	}
	if n := len(p.requests()); n != 2 { // both to Google
		t.Errorf("%d requests, want 2", n)
	}
}

func TestNoQuery(t *testing.T) {
	p := newProvider(t, reply(200, olEmpty))
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL, GoogleAPIKey: "secret-key"}
	for _, q := range []Query{{}, {Author: "Only Author"}, {ISBN: "9780306406158"}, {Title: ` "?" `}} {
		if _, err := c.Search(context.Background(), q); !errors.Is(err, ErrNoQuery) {
			t.Errorf("%+v: err = %v", q, err)
		}
	}
	if len(p.requests()) != 0 {
		t.Error("requests were made")
	}
}

func TestQueryEscaping(t *testing.T) {
	p := newProvider(t, reply(500, ""))
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL, GoogleAPIKey: "secret-key"}
	_, _ = c.Search(context.Background(), Query{Title: `Go: "A&B" OR (x) isbn:1 #é%`, Author: "O'Brien&limit=99"})
	reqs := p.byQuery()
	if len(reqs) != 3 {
		t.Fatalf("%d requests, want 3", len(reqs))
	}
	want := []url.Values{
		{"q": {"intitle:Go intitle:A intitle:B intitle:or intitle:x intitle:isbn intitle:1 intitle:#é% inauthor:O'Brien inauthor:limit inauthor:99"}, "maxResults": {"10"}},
		{"title": {"Go A B or x isbn 1 #é%"}, "author": {"O'Brien limit 99"}, "limit": {"10"}, "fields": {openLibraryFields}},
		{"q": {"Go A B or x isbn 1 #é% O'Brien limit 99"}, "maxResults": {"10"}},
	}
	want[0], want[1], want[2] = want[1], want[2], want[0] // sorted by q
	for i, r := range reqs {
		if got := r.URL.Query(); !reflect.DeepEqual(got, want[i]) {
			t.Errorf("request %d: %v", i, got)
		}
	}
}

// Words that no provider can find would make every search fail.
func TestWordsWithoutLetters(t *testing.T) {
	p := newProvider(t, reply(500, ""))
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL, GoogleAPIKey: "secret-key"}
	_, _ = c.Search(context.Background(), Query{Title: "Bumi — Manusia … # 2 日本", Author: "– Pram ."})
	reqs := p.byQuery()
	if len(reqs) != 3 {
		t.Fatalf("%d requests, want 3", len(reqs))
	}
	if q := reqs[0].URL.Query(); q.Get("title") != "Bumi Manusia 2 日本" || q.Get("author") != "Pram" {
		t.Errorf("Open Library: %v", q)
	}
	if q := reqs[2].URL.Query().Get("q"); q != "intitle:Bumi intitle:Manusia intitle:2 intitle:日本 inauthor:Pram" {
		t.Errorf("Google: %s", q)
	}
	if _, err := c.Search(context.Background(), Query{Title: "— … #"}); !errors.Is(err, ErrNoQuery) {
		t.Errorf("title without words: %v", err)
	}
}

func TestMagazinesAreDropped(t *testing.T) {
	ol := newProvider(t, reply(200, olEmpty))
	gb := newProvider(t, reply(200, `{"totalItems":3,"items":[
		{"id":"a","volumeInfo":{"title":"Tempo","printType":"MAGAZINE"}},
		{"id":"b","volumeInfo":{"title":"Tempo","printType":"magazine"}},
		{"id":"c","volumeInfo":{"title":"Tempo","printType":"BOOK"}}]}`))
	c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
	res, err := c.Search(context.Background(), Query{Title: "Tempo"})
	if err != nil || len(res.Candidates) != 1 || res.Candidates[0].SourceID != "c" {
		t.Errorf("got %+v, %v", res.Candidates, err)
	}
}

// Some editions list a placeholder before the real publisher.
func TestFirstUsablePublisher(t *testing.T) {
	p := newProvider(t, reply(200, `{"docs":[{"key":"/works/OL1W","title":"x","editions":{"docs":[
		{"key":"/books/OL1M","publisher":["[s.n.]","  ","Balai Pustaka","Lain"]}]}}]}`))
	c := Client{OpenLibraryURL: p.URL}
	res, err := c.Search(context.Background(), Query{Title: "x"})
	if err != nil || len(res.Candidates) != 1 || value(res.Candidates[0].Publisher) != "Balai Pustaka" {
		t.Errorf("got %+v, %v", res.Candidates, err)
	}
}

// A redirect to another host must not be followed, not even to look.
func TestRedirectToOtherHost(t *testing.T) {
	other := newProvider(t, reply(200, gbOne))
	gb := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+r.URL.RequestURI(), http.StatusFound)
	})
	ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/search.json" { // on the same host it is followed
			http.Redirect(w, r, "/new.json", http.StatusFound)
			return
		}
		reply(200, olOne)(w, r)
	})
	c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
	res, err := c.Search(context.Background(), Query{Title: "x"})
	if err != nil || len(res.Candidates) != 1 || res.Candidates[0].Source != OpenLibrary || len(res.Warnings) != 1 {
		t.Errorf("got %+v, %v", res, err)
	}
	if len(gb.requests()) != 2 || len(other.requests()) != 0 {
		t.Errorf("%d requests to Google, %d to the other host", len(gb.requests()), len(other.requests()))
	}
}

func TestGooglePlainTextQuery(t *testing.T) {
	const (
		right = `{"id":"right","volumeInfo":{"title":"Right","industryIdentifiers":[{"type":"ISBN_10","identifier":"0134494326"}]}}`
		wrong = `{"id":"wrong","volumeInfo":{"title":"Wrong","industryIdentifiers":[{"type":"ISBN_13","identifier":"9780306406157"}]}}`
		none  = `{"id":"none","volumeInfo":{"title":"No ISBN"}}`
	)
	tests := map[string]struct {
		query           Query
		operator, plain http.HandlerFunc
		wantQueries     []string
		wantIDs         []string
		warnings        int
	}{
		"title": {
			Query{Title: "Clean Architecture", Author: "Robert Martin"}, reply(200, gbEmpty), reply(200, gbOne),
			[]string{"intitle:Clean intitle:Architecture inauthor:Robert inauthor:Martin", "Clean Architecture Robert Martin"}, []string{"g"}, 0,
		},
		"ISBN": {
			Query{ISBN: "9780134494326"}, reply(200, gbEmpty), reply(200, `{"items":[`+wrong+","+none+","+right+`]}`),
			[]string{"isbn:9780134494326", "9780134494326"}, []string{"right"}, 0,
		},
		"ISBN, other books only": {
			Query{ISBN: "9780134494326"}, reply(200, `{"items":[`+wrong+`]}`), reply(200, `{"items":[`+wrong+","+none+`]}`),
			[]string{"isbn:9780134494326", "9780134494326"}, nil, 0,
		},
		"operators work": {
			Query{Title: "x"}, reply(200, gbOne), reply(500, ""), nil, []string{"g"}, 0, // the plain one may be cancelled before it is sent
		},
		"plain text fails": {
			Query{Title: "x"}, reply(200, gbEmpty), reply(429, ""), []string{"intitle:x", "x"}, nil, 1,
		},
		"operators fail": {
			Query{Title: "x"}, reply(500, ""), reply(200, gbOne), []string{"intitle:x", "x"}, []string{"g"}, 1,
		},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			ol := newProvider(t, reply(200, olEmpty))
			gb := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.Contains(r.URL.Query().Get("q"), ":") {
					tt.operator(w, r)
				} else {
					tt.plain(w, r)
				}
			})
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
			res, err := c.Search(context.Background(), tt.query)
			if err != nil {
				t.Fatal(err)
			}
			var queries, ids []string
			for _, r := range gb.byQuery() {
				queries = append(queries, r.URL.Query().Get("q"))
			}
			for _, c := range res.Candidates {
				ids = append(ids, c.SourceID)
			}
			slices.Sort(tt.wantQueries)
			if tt.wantQueries != nil && !reflect.DeepEqual(queries, tt.wantQueries) || !reflect.DeepEqual(ids, tt.wantIDs) || len(res.Warnings) != tt.warnings {
				t.Errorf("queries %q, candidates %q, warnings %v", queries, ids, res.Warnings)
			}
		})
	}
}

// Many tiny values must not take a multiple of the response in memory, nor time
// beyond the limit, which decoding does not check. The time limit applies only
// without the race detector, which makes decoding up to ten times slower and with
// a busy machine exceeded it. The slowest case takes 0.2 s.
func TestHostileJSON(t *testing.T) {
	fill := func(before, item, after string) string {
		n := (maxResponse - len(before) - len(after)) / len(item)
		return before + strings.Repeat(item, n) + after
	}
	for name, body := range map[string]string{
		"docs":        fill(`{"docs":[1`, `,1`, `]}`),
		"editions":    fill(`{"docs":[{"key":"/works/OL1W","editions":{"docs":[1`, `,1`, `]}}]}`),
		"isbn":        fill(`{"docs":[{"key":"/works/OL1W","title":"x","editions":{"docs":[{"key":"/books/OL1M","isbn":[1`, `,1`, `]}]}}]}`),
		"title array": fill(`{"docs":[{"key":"/works/OL1W","title":[1`, `,1`, `]}]}`),
		"title keys":  fill(`{"docs":[{"key":"/works/OL1W","title":{"a":1`, `,"b":1`, `}}]}`),
		"same key":    fill(`{"docs":[1]`, `,"docs":[1]`, `}`),
		"nested":      fill(`{"docs":[`, `[`, ``),
		"items":       fill(`{"items":[{"id":"a","volumeInfo":{"industryIdentifiers":[{}`, `,{}`, `]}}]}`),
	} {
		t.Run(name, func(t *testing.T) {
			p := newProvider(t, reply(200, body))
			c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL, GoogleAPIKey: "secret-key"}
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			start := time.Now()
			_, _ = c.Search(context.Background(), Query{Title: "x"})
			d := time.Since(start)
			runtime.ReadMemStats(&after)
			mb := (after.TotalAlloc - before.TotalAlloc) >> 20
			t.Logf("%d MB allocated in total, %v", mb, d)
			if mb > 40 {
				t.Errorf("%d MB allocated in total", mb)
			}
			if !raceEnabled && d > totalTimeout-googleTimeout {
				t.Errorf("took %v", d)
			}
		})
	}
}

func TestMaxCandidates(t *testing.T) {
	var docs []string
	for i := range 30 {
		docs = append(docs, fmt.Sprintf(`{"key":"/works/OL%dW","title":"T%d"}`, i, i))
	}
	p := newProvider(t, reply(200, `{"docs":[`+strings.Join(docs, ",")+`]}`))
	c := Client{HTTPClient: p.Client(), OpenLibraryURL: p.URL}
	res, err := c.Search(context.Background(), Query{Title: "x"})
	if err != nil || len(res.Candidates) != 10 || len(p.requests()) != 1+maxDescriptions {
		t.Errorf("%d candidates, %d requests, %v", len(res.Candidates), len(p.requests()), err)
	}
}

// The order of an answer Google gave in December 2026.
func TestMatchingBooksFirst(t *testing.T) {
	gb := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Query().Get("q"), ":") {
			reply(200, gbEmpty)(w, r)
			return
		}
		reply(200, `{"items":[{"id":"a","volumeInfo":{"title":"Hamlet","authors":["William Shakespeare"]}},
			{"id":"b","volumeInfo":{"title":"Java Programming","authors":["Arun Pal"]}},
			{"id":"c","volumeInfo":{"title":"Clean Architecture","authors":["Robert C. Martin"]}}]}`)(w, r)
	})
	c := Client{GoogleBooksURL: gb.URL, GoogleAPIKey: "secret-key"}
	q := Query{Title: "Clean Architecture", Author: "Robert Martin"}
	res, err := c.Search(context.Background(), q)
	if err != nil || len(res.Candidates) != 3 {
		t.Fatalf("got %+v, %v", res, err)
	}
	if ids := res.Candidates[0].SourceID + res.Candidates[1].SourceID + res.Candidates[2].SourceID; ids != "cab" {
		t.Errorf("order %s", ids)
	}
	if m, _, err := c.Match(context.Background(), q); err != nil || m == nil || m.SourceID != "c" {
		t.Errorf("matched %+v, %v", m, err)
	}
}
