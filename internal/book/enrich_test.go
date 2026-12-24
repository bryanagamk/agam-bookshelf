package book

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
)

const testKey = "geheim-key"

// newEnrichEnv has fake providers; olStatus and gbStatus may be changed.
func newEnrichEnv(t *testing.T) (e *env, id int64, olStatus, gbStatus *atomic.Int64, lastQuery func() url.Values) {
	olStatus, gbStatus = &atomic.Int64{}, &atomic.Int64{}
	olStatus.Store(200)
	var last atomic.Pointer[url.Values]
	last.Store(&url.Values{})
	provider := func(status *atomic.Int64, body string) string {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if q := r.URL.Query(); q.Has("fields") {
				last.Store(&q)
			}
			w.WriteHeader(int(status.Load()))
			_, _ = fmt.Fprint(w, body)
		}))
		t.Cleanup(srv.Close)
		return srv.URL
	}
	gbStatus.Store(500)
	e = newEnv(t, &enrich.Client{
		OpenLibraryURL: provider(olStatus, `{"docs":[{"key":"/works/OL1W","title":"Dari OL"}]}`),
		GoogleBooksURL: provider(gbStatus, `{"items":[{"id":"g","volumeInfo":{"title":"Dari Google"}}]}`),
		GoogleAPIKey:   testKey,
	})
	id, _, _ = e.addBook("Bumi Manusia", false)
	decode[Detail](e, e.patch(id, `{"authors":["Zed","Andi"],"isbn":"9780134494166"}`))
	return e, id, olStatus, gbStatus, func() url.Values { return *last.Swap(&url.Values{}) }
}

func TestEnrichQuery(t *testing.T) {
	e, id, _, _, lastQuery := newEnrichEnv(t)
	for _, c := range []struct{ params, q, title, author string }{
		{"", "isbn:9780134494166", "", ""},
		{"?title=Lain", "", "Lain", "Zed"},
		{"?author=Pram", "", "Bumi Manusia", "Pram"},
		{"?author=", "", "Bumi Manusia", ""},
		{"?isbn=0306406152", "isbn:9780306406157", "", ""},
		{"?isbn=978-0-306-40615-7&title=x", "isbn:9780306406157", "", ""},
		{"?isbn=123", "", "Bumi Manusia", "Zed"},
		{"?isbn=", "", "Bumi Manusia", "Zed"},
	} {
		res := decode[enrich.Result](e, e.do(1, http.MethodGet, fmt.Sprintf("/books/%d/enrich%s", id, c.params), "", ""))
		if q := lastQuery(); q.Get("q") != c.q || q.Get("title") != c.title || q.Get("author") != c.author {
			t.Errorf("%q asks for %v, want %+v", c.params, q, c)
		}
		if len(res.Candidates) != 1 || (res.Query.ISBN == nil) != (c.q == "") {
			t.Errorf("%q: %+v", c.params, res)
		}
	}
	target := fmt.Sprintf("/books/%d/enrich", id)
	e.wantError(e.do(1, http.MethodGet, target+"?title=", "", ""), 422, "missing_query")
	e.wantError(e.do(1, http.MethodGet, target+"?title=%E2%80%94&isbn=1", "", ""), 422, "missing_query")
	if q := lastQuery(); len(q) != 0 {
		t.Errorf("a provider was asked for %v", q)
	}
	long := strings.Repeat("9", 501)
	e.wantError(e.do(1, http.MethodGet, target+"?title="+long+"&author="+long+"&isbn="+long, "", ""), 422, "validation_failed", "title", "author", "isbn")
}

func TestEnrichProviderFailures(t *testing.T) {
	e, id, ol, gb, _ := newEnrichEnv(t)
	before := e.get(1, id)
	target := fmt.Sprintf("/books/%d/enrich", id)

	gb.Store(503)
	rec := e.do(1, http.MethodGet, target, "", "")
	if res := decode[enrich.Result](e, rec); len(res.Candidates) != 1 || res.Candidates[0].Source != enrich.OpenLibrary || strings.Contains(rec.Body.String(), "arnings") {
		t.Errorf("got %s", rec.Body)
	}
	if log := e.log.String(); !strings.Contains(log, "level=WARN") || !strings.Contains(log, "google_books: status 503") {
		t.Errorf("the failure is not in the log: %s", log)
	}

	ol.Store(500)
	gb.Store(400) // as for a wrong API key
	e.wantError(e.do(1, http.MethodGet, target, "", ""), 502, "upstream_error")
	log := e.log.String()
	if !strings.Contains(log, "google_books: status 400") || strings.Contains(log, "level=ERROR") || strings.Contains(log, testKey) {
		t.Errorf("log: %s", log)
	}
	if after := e.get(1, id); !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Error("Fetch Info changed the book")
	}
}
