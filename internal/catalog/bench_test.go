package catalog

import (
	"cmp"
	"database/sql"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// BenchmarkCatalog reports the p50 and p95 latency of requests to a library of
// 10,000 books (target: p95 below 50 ms), for 1 and 4 parallel clients:
//
//	go test -run '^$' -bench Catalog -benchtime 200x ./internal/catalog
//
// It is not a test with a limit, because the numbers depend on the machine and
// its load.
func BenchmarkCatalog(b *testing.B) {
	d := dbtest.NewFile(b)
	seedLibrary(b, d, 10_000)
	// A reader of many series: about 500 series, a third of the books in them finished.
	exec(b, d, `INSERT OR IGNORE INTO reading_progress (user_id, book_id, page, percentage, status, client_updated_at, updated_at)
		SELECT 1, id, 100, 100, 'finished', created_at, created_at FROM books WHERE series <> '' AND id % 3 = 0`)
	exec(b, d, "UPDATE books SET uploaded_by = 1 WHERE id % 2 = 0") // by far more than anybody uploads
	h := newHandler(d)
	first := decode[page](b, get(b, h, 1, "/books?q=a&limit=24"))
	common := commonWords(b, d)
	tag := first.Items[0].Tags[0]
	publisher := decode[NamePage](b, get(b, h, 1, "/publishers?sort=book_count&limit=1")).Items[0].Name
	for _, bm := range []struct{ name, target string }{
		{"newest", "/books"},
		{"title", "/books?sort=title"},
		{"last_read", "/books?sort=last_read"},
		{"series", "/books?sort=series"},
		{"series_page_2", "/books?sort=series&cursor=" + decode[page](b, get(b, h, 1, "/books?sort=series")).next()},
		{"series_one", "/books?sort=series&series=" + url.QueryEscape(decode[NamePage](b, get(b, h, 1, "/series?sort=book_count&limit=1")).Items[0].Name)},
		{"series_search_1_letter", "/books?sort=series&q=a"},
		{"search_1_letter", "/books?q=a"},
		{"search_1_letter_page_2", "/books?q=a&cursor=" + first.next()},
		{"search_1_letter_by_newest", "/books?q=a&sort=newest"},
		{"search_2_letters", "/books?q=ka"},
		{"search_word", "/books?q=kaba"},
		{"search_2_words", "/books?q=ka+se"},
		{"search_many_words", "/books?q=" + url.QueryEscape(strings.Join(strings.Split("abcdefghijklmnopqrstuvwxyz", ""), " "))},
		{"search_66_words", "/books?q=" + url.QueryEscape(manyWords(66))},
		{"search_common_letters", "/books?q=" + url.QueryEscape("a k s m p b t d n l r i")},
		{"search_common_words", "/books?q=" + url.QueryEscape(firstRunes(strings.Join(common[:60], " "), 200))},
		{"search_common_phrase", "/books?q=" + url.QueryEscape(firstRunes(strings.Join(common[:60], "-"), 200))},
		{"search_and_filter", "/books?q=a&tag=" + url.QueryEscape(tag)},
		{"filter_tag", "/books?sort=title&tag=" + url.QueryEscape(decode[page](b, get(b, h, 1, "/books?limit=1")).Items[0].Tags[0])},
		{"filter_language_common", "/books?language=id"},
		{"filter_language_common_by_title", "/books?language=id&sort=title"},
		{"filter_language_rare", "/books?language=jv"},
		{"filter_languages", "/books?language=id&language=en"},
		{"filter_publisher", "/books?publisher=" + url.QueryEscape(publisher)},
		{"uploads", "/books?uploaded_by_me=true"},
		{"uploads_by_title", "/books?uploaded_by_me=true&sort=title"},
		{"uploads_by_last_read", "/books?uploaded_by_me=true&sort=last_read"},
		{"uploads_by_series", "/books?uploaded_by_me=true&sort=series"},
		{"uploads_search", "/books?uploaded_by_me=true&q=a"},
		{"filter_all", "/books?language=id&language=en&tag=" + url.QueryEscape(tag) + "&publisher=" + url.QueryEscape(publisher)},
		{"authors", "/authors?q=a"},
		{"authors_most_used", "/authors?sort=book_count"},
		{"publishers", "/publishers"},
		{"languages", "/languages"},
		{"continue_reading", "/books/continue-reading"},
		{"series_names", "/series"},
		{"series_names_most_used", "/series?sort=book_count&limit=100"}, // when the catalog is opened
		{"series_names_prefix", "/series?q=seri+k&limit=100"},
		{"continue_series", "/series/continue?limit=24"},
	} {
		for _, clients := range []int{1, 4} {
			b.Run(bm.name+"/clients="+string(rune('0'+clients)), func(b *testing.B) {
				var mu sync.Mutex
				var all []time.Duration
				var wg sync.WaitGroup
				for c := range clients {
					wg.Go(func() {
						for i := c; i < b.N; i += clients {
							rec := httptest.NewRecorder()
							req := request(1, bm.target)
							start := time.Now()
							h.ServeHTTP(rec, req)
							took := time.Since(start)
							if rec.Code != http.StatusOK {
								b.Errorf("status %d: %s", rec.Code, rec.Body)
							}
							mu.Lock()
							all = append(all, took)
							mu.Unlock()
						}
					})
				}
				wg.Wait()
				slices.Sort(all)
				ms := func(q float64) float64 { return float64(all[int(q*float64(len(all)-1))].Microseconds()) / 1000 }
				b.ReportMetric(ms(0.50), "p50-ms")
				b.ReportMetric(ms(0.95), "p95-ms")
				b.ReportMetric(0, "ns/op")
			})
		}
	}
}

// manyWords returns n different words of two letters.
func manyWords(n int) string {
	words := make([]string, n)
	for i := range words {
		words[i] = string([]byte{"aeioubdgkl"[i%10], byte('a' + i/10*3)})
	}
	return strings.Join(words, " ")
}

// commonWords returns the words of the descriptions, most frequent first.
func commonWords(b *testing.B, d *db.DB) []string {
	count := map[string]int{}
	err := each(b.Context(), d.Read(), func(rows *sql.Rows) error {
		var text string
		err := rows.Scan(&text)
		for _, w := range strings.Fields(text) {
			count[w]++
		}
		return err
	}, "SELECT description FROM books")
	if err != nil {
		b.Fatal(err)
	}
	return slices.SortedFunc(maps.Keys(count), func(x, y string) int { return cmp.Or(count[y]-count[x], strings.Compare(x, y)) })
}
