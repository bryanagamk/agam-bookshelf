package enrich

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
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
	gb := newProvider(t, reply(200, gbOne))
	c := Client{OpenLibraryURL: ol.URL + "/", GoogleBooksURL: gb.URL}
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
   "cover_image_url": "https://covers.openlibrary.org/b/id/240727-L.jpg"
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
   "cover_image_url": null
  }
 ]
}`
	if string(got) != want {
		t.Errorf("got %s", got)
	}
	if len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0].Error(), "OL100003W") {
		t.Errorf("warnings: %v", res.Warnings)
	}
	if len(gb.requests()) != 0 {
		t.Error("Google Books was asked although Open Library had results")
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
	c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: ol.URL}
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
			PublishedYear: &year, Language: str("en"),
			CoverImageURL: str("https://books.google.com/books/content?id=aaaaaaaaaaaa&img=1&printsec=frontcover&source=gbs_api&zoom=1"),
		},
		{Source: GoogleBooks, SourceID: "cccccccccccc", Title: str("Old Scan"), Authors: []string{}},
	}
	if !reflect.DeepEqual(res.Candidates, want) {
		got, _ := json.MarshalIndent(res.Candidates, "", " ")
		t.Errorf("got %s", got)
	}
	r := gb.requests()[0]
	if r.URL.Path != "/books/v1/volumes" || r.URL.Query().Get("q") != "isbn:9780134494326" {
		t.Errorf("request %s", r.URL)
	}
	if r.Header.Get("X-Goog-Api-Key") != "secret-key" || strings.Contains(r.URL.String(), "secret") {
		t.Error("API key not only in the header")
	}

	res, err = c.Search(context.Background(), Query{Title: "Clean", Author: "Martin"})
	if err != nil || len(res.Candidates) != 3 || value(res.Candidates[1].Language) != "pt-BR" {
		t.Errorf("by title: %+v, %v", res, err)
	}
}

func TestFallback(t *testing.T) {
	quota := reply(429, fixture(t, "google-quota.json"))
	tests := map[string]struct {
		ol, gb   http.HandlerFunc
		want     string // title of the only candidate
		err      error
		warnings int
		gbCalls  int
	}{
		"found":                 {reply(200, olOne), quota, "From OL", nil, 0, 0},
		"empty":                 {reply(200, olEmpty), reply(200, gbOne), "From Google", nil, 0, 1},
		"error":                 {reply(503, ""), reply(200, gbOne), "From Google", nil, 1, 1},
		"not JSON":              {reply(200, "<html>"), reply(200, gbOne), "From Google", nil, 1, 1},
		"other JSON":            {reply(200, `{"error":"x"}`), reply(200, gbOne), "From Google", nil, 1, 1},
		"timeout":               {hang, reply(200, gbOne), "From Google", nil, 1, 1},
		"only useless results":  {reply(200, `{"docs":[{"key":"/works/OL1W"}]}`), reply(200, gbOne), "From Google", nil, 0, 1},
		"both empty":            {reply(200, olEmpty), reply(200, gbEmpty), "", nil, 0, 1},
		"error, then empty":     {reply(500, ""), reply(200, gbEmpty), "", nil, 1, 1},
		"empty, then error":     {reply(200, olEmpty), quota, "", nil, 1, 1},
		"both errors":           {reply(500, ""), quota, "", ErrUnavailable, 0, 1},
		"both timeouts":         {hang, hang, "", ErrUnavailable, 0, 1},
		"Google, no items":      {reply(500, ""), reply(200, `{}`), "", ErrUnavailable, 0, 1},
		"too large":             {reply(200, strings.Repeat(" ", maxResponse)+olOne), reply(200, gbOne), "From Google", nil, 1, 1},
		"redirect to elsewhere": {http.RedirectHandler("http://other.example/", http.StatusFound).ServeHTTP, reply(200, gbOne), "From Google", nil, 1, 1},
		"redirect loop":         {http.RedirectHandler("/search.json", http.StatusFound).ServeHTTP, reply(200, gbOne), "From Google", nil, 1, 1},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ol := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasPrefix(r.URL.Path, "/works/") {
					reply(200, `{}`)(w, r)
					return
				}
				tt.ol(w, r)
			})
			gb := newProvider(t, tt.gb)
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL}
			if strings.Contains(name, "timeout") {
				c.openLibrary, c.total = 200*time.Millisecond, time.Second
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
			if title != tt.want || len(res.Warnings) != tt.warnings || len(gb.requests()) != tt.gbCalls {
				t.Errorf("title %q, warnings %v, %d calls to Google", title, res.Warnings, len(gb.requests()))
			}
			if err == nil && res.Candidates == nil {
				t.Error("candidates are nil, which is null in JSON")
			}
		})
	}
}

// The real limits: 5 seconds in total although both providers hang.
func TestTotalTimeout(t *testing.T) {
	t.Parallel()
	p := newProvider(t, hang)
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL}
	start := time.Now()
	_, err := c.Search(context.Background(), Query{Title: "x"})
	if d := time.Since(start); !errors.Is(err, ErrUnavailable) || d < 4*time.Second || d > 6*time.Second {
		t.Errorf("%v after %v", err, d)
	}
	if n := len(p.requests()); n != 2 {
		t.Errorf("%d requests, want 2", n)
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
	c := Client{OpenLibraryURL: ol.URL, openLibrary: 300 * time.Millisecond}
	res, err := c.Search(context.Background(), Query{Title: "x"})
	if err != nil || len(res.Candidates) != 1 || len(res.Warnings) != 1 {
		t.Errorf("got %+v, %v", res, err)
	}
}

func TestContext(t *testing.T) {
	p := newProvider(t, hang)
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := c.Search(ctx, Query{Title: "x"}); !errors.Is(err, context.DeadlineExceeded) || errors.Is(err, ErrUnavailable) {
		t.Errorf("err = %v", err)
	}
	if n := len(p.requests()); n != 1 {
		t.Errorf("%d requests, want 1", n)
	}
}

func TestNoQuery(t *testing.T) {
	p := newProvider(t, reply(200, olEmpty))
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL}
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
	c := Client{OpenLibraryURL: p.URL, GoogleBooksURL: p.URL}
	_, _ = c.Search(context.Background(), Query{Title: `Go: "A&B" OR (x) isbn:1 #é%`, Author: "O'Brien&limit=99"})
	reqs := p.requests()
	want := []url.Values{
		{"title": {"Go A B or x isbn 1 #é%"}, "author": {"O'Brien limit 99"}, "limit": {"10"}, "fields": {openLibraryFields}},
		{"q": {"intitle:Go A B or x isbn 1 #é% inauthor:O'Brien limit 99"}, "maxResults": {"10"}, "printType": {"books"}},
	}
	for i, r := range reqs {
		if got := r.URL.Query(); !reflect.DeepEqual(got, want[i]) {
			t.Errorf("request %d: %v", i, got)
		}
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
