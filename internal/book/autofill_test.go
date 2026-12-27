package book

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
)

// newAutofillEnv has a fake Google Books with one answer; Open Library has none.
func newAutofillEnv(t *testing.T, handler http.HandlerFunc) *env {
	t.Helper()
	gb := httptest.NewServer(handler)
	t.Cleanup(gb.Close)
	ol := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = fmt.Fprint(w, `{"docs":[]}`) }))
	t.Cleanup(ol.Close)
	return newEnv(t, &enrich.Client{GoogleBooksURL: gb.URL, OpenLibraryURL: ol.URL, GoogleAPIKey: testKey})
}

func answer(body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = fmt.Fprint(w, body) }
}

// The PDF says: "Agam Sample Book" by Rina Pustaka and Budi Santoso.
const sampleVolume = `{"items":[{"id":"g","volumeInfo":{"title":"Agam Sample Book","authors":["Rina Pustaka"],"publisher":"Balai",
	"publishedDate":"2020","description":"Dari Google.","language":"id","categories":["Fiction / PDF / Sejarah"],
	"industryIdentifiers":[{"type":"ISBN_13","identifier":"9780134494166"}]}}]}`

func TestUploadUsesInfoOfProvider(t *testing.T) {
	e := newAutofillEnv(t, answer(sampleVolume))
	other, _, _ := e.addBook("Lain", false)
	decode[Detail](e, e.patch(other, `{"tags":["fiction"]}`))

	res := decode[uploadResult](e, e.complete(e.upload("a.pdf", fixture(t, "text-with-metadata.pdf"), "")))
	if res.Status != statusCreated || res.InfoSource == nil || *res.InfoSource != enrich.GoogleBooks {
		t.Fatalf("got %+v", res)
	}
	b := e.get(1, res.Book.ID)
	if b.Description != "Dari Google." || b.ISBN != "9780134494166" || b.Publisher != "Balai" || b.Language != "id" ||
		b.PublishedYear == nil || *b.PublishedYear != 2020 || !reflect.DeepEqual(b.Authors, []string{"Rina Pustaka"}) {
		t.Errorf("got %+v", b)
	}
	// Together with those of the PDF, none twice; "fiction" is written as in the other book.
	if want := []string{"fiction", "fixture", "metadata", "pdf", "Sejarah"}; !reflect.DeepEqual(b.Tags, want) || !reflect.DeepEqual(res.Book.Tags, want) {
		t.Errorf("tags %q and %q, want %q", b.Tags, res.Book.Tags, want)
	}

	again := decode[uploadResult](e, e.complete(e.upload("b.pdf", fixture(t, "text-with-metadata.pdf"), "")))
	if again.Status != statusDuplicate || again.InfoSource != nil {
		t.Errorf("got %+v", again)
	}
}

// The series is only known from the PDF, and what a provider lacks stays.
func TestUploadInfoKeepsImprintOfThePDF(t *testing.T) {
	const (
		info = "/Title (Agam Sample Book) /Author (Rina Pustaka) /Publisher (Dari PDF) /Year 1999 /Series (Dwilogi) /SeriesIndex 2"
		xmp  = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:language>en</dc:language></rdf:Description></rdf:RDF>`

		noVolume = `{"totalItems":0}`
		noDocs   = `{"docs":[]}`
		doc      = `{"docs":[{"key":"/works/OL1W","title":"Agam Sample Book","author_name":["Rina Pustaka"]`
		edition  = `,"editions":{"docs":[{"key":"/books/OL1M","title":"Agam Sample Book","publisher":["Balai"],"publish_date":["2020"],"language":["ind"]}]}`
		work     = `{"message":{"type":"book","title":["Agam Sample Book"],"author":[{"given":"Rina","family":"Pustaka"}]`
	)
	volumeWithGaps := strings.NewReplacer(`"language":"id",`, "", `"publisher":"Balai",`, "", `"publishedDate":"2020",`, "").Replace(sampleVolume)
	for name, tt := range map[string]struct {
		filename               string
		google, open, crossref string
		source                 enrich.Source
		want                   string
	}{
		"Google Books":           {"a.pdf", sampleVolume, noDocs, "", enrich.GoogleBooks, "Balai|2020|Dwilogi|2|id"},
		"Google Books with gaps": {"a.pdf", volumeWithGaps, noDocs, "", enrich.GoogleBooks, "Dari PDF|1999|Dwilogi|2|en"},
		"Open Library":           {"a.pdf", noVolume, doc + edition + "}]}", "", enrich.OpenLibrary, "Balai|2020|Dwilogi|2|id"},
		"Open Library with gaps": {"a.pdf", noVolume, doc + "}]}", "", enrich.OpenLibrary, "Dari PDF|1999|Dwilogi|2|en"},
		"Crossref":               {"10.1234_abc.pdf", noVolume, noDocs, work + `,"publisher":"Balai","issued":{"date-parts":[[2020]]},"language":"id"}}`, enrich.Crossref, "Balai|2020|Dwilogi|2|id"},
		"Crossref with gaps":     {"10.1234_abc.pdf", noVolume, noDocs, work + "}}", enrich.Crossref, "Dari PDF|1999|Dwilogi|2|en"},
	} {
		t.Run(name, func(t *testing.T) {
			serve := func(body string) string {
				s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if strings.HasPrefix(r.URL.Path, "/works/OL") { // the description in Open Library
						answer("{}")(w, r)
						return
					}
					answer(body)(w, r)
				}))
				t.Cleanup(s.Close)
				return s.URL
			}
			e := newEnv(t, &enrich.Client{GoogleBooksURL: serve(tt.google), OpenLibraryURL: serve(tt.open), CrossrefURL: serve(tt.crossref), GoogleAPIKey: testKey})
			res := decode[uploadResult](e, e.complete(e.upload(tt.filename, pdfWith(info, xmp), "")))
			b := e.get(1, res.Book.ID)
			if got := imprintOf(b) + "|" + b.Language; res.InfoSource == nil || *res.InfoSource != tt.source || got != tt.want {
				t.Errorf("got %q from %v, want %q; log: %s", got, res.InfoSource, tt.want, e.log)
			}
			if res.Book.Series == nil || *res.Book.Series != "Dwilogi" || !slices.Equal(e.search("Dwilogi"), []int64{b.ID}) {
				t.Errorf("answer %+v, search %v", res.Book, e.search("Dwilogi"))
			}
		})
	}
}

func TestUploadFindsISBNInFileName(t *testing.T) {
	e := newAutofillEnv(t, func(w http.ResponseWriter, r *http.Request) {
		if q := r.URL.Query().Get("q"); q != "isbn:9780134494166" && q != "9780134494166" {
			t.Errorf("asked for %q", q)
		}
		answer(sampleVolume)(w, r)
	})
	res := decode[uploadResult](e, e.complete(e.upload("978-0-13-449416-6.pdf", fixture(t, "text-no-metadata.pdf"), "")))
	if res.InfoSource == nil || res.Book.Title != "Agam Sample Book" {
		t.Errorf("got %+v", res)
	}
}

func TestUploadWithoutInfoKeepsThePDF(t *testing.T) {
	for name, handler := range map[string]http.HandlerFunc{
		"not found":    answer(`{"totalItems":0}`),
		"another book": answer(strings.ReplaceAll(sampleVolume, "Rina Pustaka", "Orang Lain")),
		"failure":      func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTooManyRequests) },
	} {
		t.Run(name, func(t *testing.T) {
			e := newAutofillEnv(t, handler)
			res := decode[uploadResult](e, e.complete(e.upload("a.pdf", fixture(t, "text-with-metadata.pdf"), "")))
			if res.Status != statusCreated || res.InfoSource != nil {
				t.Fatalf("got %+v", res)
			}
			b := e.get(1, res.Book.ID)
			if b.Title != "Agam Sample Book" || len(b.Authors) != 2 || b.ISBN != "" || b.Publisher != "" || !reflect.DeepEqual(b.Tags, []string{"fixture", "metadata", "pdf"}) {
				t.Errorf("got %+v", b)
			}
			if log := e.log.String(); strings.Contains(log, testKey) || strings.Contains(log, "level=ERROR") || strings.Contains(log, "level=WARN") != (name == "failure") {
				t.Errorf("log: %s", log)
			}
		})
	}
}

// What an admin typed while the providers were asked is not overwritten.
func TestUploadInfoDoesNotOverwriteEdits(t *testing.T) {
	var e *env
	var once sync.Once // two queries run at the same time, and one may outlive the test
	e = newAutofillEnv(t, func(w http.ResponseWriter, r *http.Request) {
		once.Do(func() { e.patch(int64(e.count("SELECT max(id) FROM books")), `{"title":"Diubah"}`) })
		answer(sampleVolume)(w, r)
	})
	res := decode[uploadResult](e, e.complete(e.upload("a.pdf", fixture(t, "text-with-metadata.pdf"), "")))
	if b := e.get(1, res.Book.ID); res.InfoSource != nil || b.Title != "Diubah" || b.ISBN != "" {
		t.Errorf("got %+v, %+v", res, b)
	}
}

func TestUploadOfPaper(t *testing.T) {
	const work = `{"message":{"type":"journal-article","title":["Agam Sample Book"],"author":[{"given":"Rina","family":"Pustaka"}],"container-title":["Jurnal Contoh"],"issued":{"date-parts":[[2024]]}}}`
	page := func(text string) string {
		b, _ := json.Marshal(map[string]string{"first_page_text": text})
		return string(b)
	}
	for name, tt := range map[string]struct {
		filename, body string
		status         int
		want           enrich.Source
	}{
		"first page":        {"a.pdf", page("Agam Sample Book\nRina Pustaka\ndoi:10.1234/abc"), 200, enrich.Crossref},
		"file name":         {"10.1234_abc.pdf", "", 200, enrich.Crossref},
		"cited":             {"a.pdf", page("Lain\ndoi:10.1234/abc"), 200, enrich.GoogleBooks},
		"no DOI":            {"a.pdf", page("Agam"), 200, enrich.GoogleBooks},
		"not in Crossref":   {"10.1234_lain.pdf", "{}", 200, enrich.GoogleBooks},
		"longest text":      {"a.pdf", page(strings.Repeat("\u0001", maxFirstPage)), 200, enrich.GoogleBooks},
		"text too long":     {"a.pdf", page(strings.Repeat("é", maxFirstPage+1)), 422, ""},
		"unacceptable body": {"a.pdf", `[]`, 400, ""},
	} {
		t.Run(name, func(t *testing.T) {
			crossref := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/works/10.1234/abc" {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				answer(work)(w, r)
			}))
			t.Cleanup(crossref.Close)
			gb := httptest.NewServer(answer(sampleVolume))
			t.Cleanup(gb.Close)
			e := newEnv(t, &enrich.Client{GoogleBooksURL: gb.URL, OpenLibraryURL: "http://127.0.0.1:1", CrossrefURL: crossref.URL, GoogleAPIKey: testKey})
			id := e.upload(tt.filename, fixture(t, "text-with-metadata.pdf"), "")
			rec := e.do(1, http.MethodPost, "/uploads/"+id+"/complete", "application/json", tt.body)
			if rec.Code != tt.status {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			if tt.status != 200 {
				if e.sessions() != 1 {
					t.Error("the session has ended")
				}
				return
			}
			res := decode[uploadResult](e, rec)
			if res.InfoSource == nil || *res.InfoSource != tt.want {
				t.Fatalf("got %+v", res)
			}
			if tt.want == enrich.Crossref && (!slices.Contains(res.Book.Tags, "Jurnal Contoh") || !slices.Contains(res.Book.Tags, "pdf")) {
				t.Errorf("tags %q", res.Book.Tags)
			}
		})
	}
}
