package book

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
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
	e = newAutofillEnv(t, func(w http.ResponseWriter, r *http.Request) {
		e.patch(int64(e.count("SELECT max(id) FROM books")), `{"title":"Diubah"}`)
		answer(sampleVolume)(w, r)
	})
	res := decode[uploadResult](e, e.complete(e.upload("a.pdf", fixture(t, "text-with-metadata.pdf"), "")))
	if b := e.get(1, res.Book.ID); res.InfoSource != nil || b.Title != "Diubah" || b.ISBN != "" {
		t.Errorf("got %+v, %+v", res, b)
	}
}
