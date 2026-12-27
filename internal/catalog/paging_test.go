package catalog

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// pages reads all pages of target.
func pages(t *testing.T, h http.Handler, target string, limit int) []Book {
	t.Helper()
	var all []Book
	next := ""
	for n := 1; ; n++ {
		p := decode[page](t, get(t, h, 1, fmt.Sprintf("%s&limit=%d&cursor=%s", target, limit, next)))
		if len(p.Items) > limit || (p.NextCursor != nil && len(p.Items) != limit) {
			t.Fatalf("%s: page %d has %d books, limit %d, next %v", target, n, len(p.Items), limit, p.NextCursor)
		}
		all = append(all, p.Items...)
		if p.NextCursor == nil {
			return all
		}
		if next = *p.NextCursor; len(next) > maxCursorLen {
			t.Fatalf("%s: cursor of %d characters", target, len(next))
		}
		if n > 200 {
			t.Fatalf("%s: does not end", target)
		}
	}
}

// tiedLibrary has many equal sort keys. All 60 books contain "kata", and user 1
// has read 20 of them.
func tiedLibrary(t *testing.T) (*db.DB, []int64) {
	d := dbtest.New(t)
	addUser(t, d, 1)
	addUser(t, d, 2)
	books := make([]testBook, 60)
	for i := range books {
		books[i] = testBook{
			Title:       []string{"buku", "Buku", "kata", "Apel " + strings.Repeat("panjang ", 20)}[i%4],
			Description: "kata" + strings.Repeat(" isi", i%3),
			Created:     testTime.Add(time.Duration(i/7) * time.Second),
		}
	}
	list := addBooks(t, d, books...)
	exec(t, d, `INSERT INTO reading_progress (user_id, book_id, status, client_updated_at, updated_at)
		SELECT 1, id, 'reading', created_at, datetime('2026-01-01', (id / 9) || ' seconds') FROM books WHERE id % 3 = 1`)
	// Must not affect user 1.
	exec(t, d, `INSERT INTO reading_progress (user_id, book_id, status, client_updated_at, updated_at)
		SELECT 2, id, 'reading', created_at, '2026-01-01 01:00:00' FROM books WHERE id % 3 = 2`)
	return d, list
}

var sortTargets = []string{"/books?", "/books?sort=title", "/books?sort=last_read", "/books?q=kata", "/books?q=kata&sort=title", "/books?q=kata&sort=last_read", "/books?q=kata&sort=newest"}

func TestPagesAreTheWholeList(t *testing.T) {
	d, list := tiedLibrary(t)
	h := newHandler(d)
	for _, target := range sortTargets {
		whole := ids(decode[page](t, get(t, h, 1, target+"&limit=100")).Items)
		if sorted := slices.Sorted(slices.Values(whole)); !slices.Equal(sorted, list) {
			t.Errorf("%s: %d books, want each of the 60 once: %v", target, len(whole), whole)
		}
		for _, limit := range []int{1, 7, 20, 59, 60} {
			wantIDs(t, fmt.Sprintf("%s in pages of %d", target, limit), ids(pages(t, h, target, limit)), whole...)
		}
	}
	dbtest.CheckFTS(t, d)
}

func TestOrder(t *testing.T) {
	d, _ := tiedLibrary(t)
	h := newHandler(d)
	newest := func(a, b Book) int { return cmp.Or(b.CreatedAt.Compare(a.CreatedAt), cmp.Compare(b.ID, a.ID)) }
	for target, order := range map[string]func(a, b Book) int{
		"/books?":               newest,
		"/books?sort=newest":    newest,
		"/books?sort=relevance": newest, // nothing to be relevant to
		"/books?sort=title": func(a, b Book) int {
			return cmp.Or(strings.Compare(strings.ToLower(a.Title), strings.ToLower(b.Title)), cmp.Compare(a.ID, b.ID))
		},
		"/books?sort=last_read": func(a, b Book) int {
			switch {
			case a.Progress == nil && b.Progress == nil:
				return newest(a, b)
			case a.Progress == nil:
				return 1
			case b.Progress == nil:
				return -1
			}
			return cmp.Or(b.Progress.UpdatedAt.Compare(*a.Progress.UpdatedAt), cmp.Compare(b.ID, a.ID))
		},
	} {
		if got := decode[page](t, get(t, h, 1, target+"&limit=100")).Items; !slices.IsSortedFunc(got, order) {
			t.Errorf("%s: wrong order: %v", target, ids(got))
		}
	}
	dbtest.CheckFTS(t, d)
}

func TestLastReadIsPersonal(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	addUser(t, d, 1)
	addUser(t, d, 2)
	list := addBooks(t, d, make([]testBook, 4)...)
	setProgress(t, d, 1, list[1], "reading", testTime)
	setProgress(t, d, 1, list[2], "reading", nil) // no time: as if never opened
	setProgress(t, d, 2, list[0], "finished", testTime.Add(time.Hour))
	books := func(userID int64) []Book {
		return decode[page](t, get(t, h, userID, "/books?sort=last_read")).Items
	}
	wantIDs(t, "user 1", ids(books(1)), list[1], list[3], list[2], list[0])
	wantIDs(t, "user 2", ids(books(2)), list[0], list[3], list[2], list[1])
	wantIDs(t, "user 3", ids(books(3)), list[3], list[2], list[1], list[0])
	for _, b := range books(1) {
		if (b.Progress != nil) != (b.ID == list[1] || b.ID == list[2]) {
			t.Errorf("user 1 sees progress %+v on book %d", b.Progress, b.ID)
		}
	}
	for _, b := range books(3) {
		if b.Progress != nil {
			t.Errorf("user 3 sees progress %+v", b.Progress)
		}
	}
	dbtest.CheckFTS(t, d)
}

// Books that stay as they are must appear exactly once, whatever happens to
// others between two requests.
func TestPagingWhileTheLibraryChanges(t *testing.T) {
	ctx := context.Background()
	write := func(t *testing.T, d *db.DB, fn func(tx *sql.Tx) error) {
		t.Helper()
		if err := d.Write(ctx, fn); err != nil {
			t.Fatal(err)
		}
	}
	for _, target := range sortTargets {
		for name, change := range map[string]func(t *testing.T, d *db.DB, last int64){
			"add": func(t *testing.T, d *db.DB, _ int64) {
				addBooks(t, d, testBook{Title: "kata", Description: "kata"}, testBook{Title: "Zebra", Description: strings.Repeat("lain ", 50)},
					testBook{Title: "Apel kata", Created: testTime.Add(time.Hour)})
			},
			"delete the last book of the page": func(t *testing.T, d *db.DB, last int64) {
				write(t, d, func(tx *sql.Tx) error { return db.DeleteBook(ctx, tx, last) })
			},
			"edit the last book of the page": func(t *testing.T, d *db.DB, last int64) {
				write(t, d, func(tx *sql.Tx) error {
					return db.BooksFTS.Update(ctx, tx, last, func() error {
						_, err := tx.ExecContext(ctx, "UPDATE books SET title = 'zzz kata', description = '', updated_at = ? WHERE id = ?", testTime.Add(time.Hour), last)
						return err
					})
				})
			},
			"read the last book of the page": func(t *testing.T, d *db.DB, last int64) {
				setProgress(t, d, 1, last, "reading", testTime.Add(time.Hour))
			},
		} {
			t.Run(target+"/"+name, func(t *testing.T) {
				d, list := tiedLibrary(t)
				h := newHandler(d)
				untouched := map[int64]bool{}
				for _, id := range list {
					untouched[id] = true
				}
				// Page by hand to know the last book.
				seen := map[int64]int{}
				cursor := ""
				for n := 0; n < 100; n++ {
					p := decode[page](t, get(t, h, 1, target+"&limit=13&cursor="+cursor))
					for _, b := range p.Items {
						seen[b.ID]++
					}
					if p.NextCursor == nil {
						break
					}
					cursor = *p.NextCursor
					last := p.Items[len(p.Items)-1].ID
					if name != "add" {
						untouched[last] = false
					}
					change(t, d, last)
				}
				for id, ok := range untouched {
					if ok && seen[id] != 1 {
						t.Errorf("book %d was listed %d times", id, seen[id])
					}
				}
				dbtest.CheckFTS(t, d)
			})
		}
	}
}

func TestCursorBelongsToItsQuery(t *testing.T) {
	d, _ := tiedLibrary(t)
	h := newHandler(d)
	issued := decode[page](t, get(t, h, 1, "/books?sort=title&limit=2")).next()
	for target, status := range map[string]int{
		"/books?sort=title&limit=50": 200, // the page size may change
		"/books?sort=newest":         400,
		"/books?sort=title&q=kata":   400,
		"/books?sort=title&q=***":    400,
		"/books?sort=title&author=x": 400,
		"/books?sort=title&tag=x":    400,
		"/books?sort=title&series=x": 400,

		"/books?sort=title&language=id": 400,
		"/books?sort=title&publisher=x": 400,
		"/authors?":                     400,
	} {
		if rec := get(t, h, 1, target+"&cursor="+issued); rec.Code != status {
			t.Errorf("%s: status %d, want %d", target, rec.Code, status)
		}
	}
	// The right query with a key that this server never issues.
	for sort, keys := range map[Sort][]string{
		SortNewest:    {"", "x", "2026-01-01"},
		SortLastRead:  {"", "x", "-", "-x"},
		SortRelevance: {"", "x", "{}x", `{"a":[{},{},{},{},{},{}]}`},
	} {
		text := map[bool]string{true: "kata"}[sort == SortRelevance]
		fp := Query{}.fingerprint(sort, text != "", matchQuery(text))
		for _, key := range keys {
			target := "/books?" + query("sort", string(sort), "q", text, "cursor", cursor{key, 1}.encode(fp))
			if rec := get(t, h, 1, target); rec.Code != http.StatusBadRequest {
				t.Errorf("%s with key %q: status %d", sort, key, rec.Code)
			}
		}
	}
	dbtest.CheckFTS(t, d)
}

func TestCursorWithFilters(t *testing.T) {
	d, list := tiedLibrary(t)
	h := newHandler(d)
	exec(t, d, "UPDATE books SET language = CASE id % 3 WHEN 0 THEN 'id' WHEN 1 THEN 'en' ELSE 'nl' END, publisher = iif(id % 2, 'A', 'B')")
	for _, target := range sortTargets {
		target += "&language=en&language=id&publisher=A"
		var want []int64
		for _, id := range list {
			if id%3 != 2 && id%2 == 1 {
				want = append(want, id)
			}
		}
		got := ids(pages(t, h, target, 7))
		if slices.Sort(got); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want each of %v once", target, got, want)
		}
	}

	issued := decode[page](t, get(t, h, 1, "/books?language=en&language=id&publisher=A&limit=2")).next()
	for target, status := range map[string]int{
		"/books?publisher=A&language=id&language=en":             200,
		"/books?publisher=A&language=id&language=en&language=id": 200,
		"/books?publisher=A&language=id&language=en&tag=":        200,
		"/books?publisher=A&language=id":                         400,
		"/books?publisher=A&language=id,en":                      400,
		"/books?publisher=A&language=id&language=en&language=nl": 400,
		"/books?publisher=B&language=id&language=en":             400,
		"/books?language=id&language=en":                         400,
		"/books?author=A&language=id&language=en":                400,
		"/books?publisher=A&tag=id&tag=en":                       400,
	} {
		if rec := get(t, h, 1, target+"&cursor="+issued); rec.Code != status {
			t.Errorf("%s: status %d, want %d", target, rec.Code, status)
		}
	}

	seen := map[string]Query{}
	for _, q := range []Query{
		{},
		{Tags: []string{"a", "b"}},
		{Tags: []string{"a,b"}},
		{Tags: []string{"a"}, Authors: []string{"b"}},
		{Authors: []string{"a", "b"}},
		{Tags: []string{"a", "1", "b"}},
		{Tags: []string{"a"}, Authors: []string{"1", "b"}},
		{Languages: []string{"1", "a"}},
		{Languages: []string{"1"}, Tags: []string{"a"}},
	} {
		fp := q.fingerprint(SortNewest, false, "")
		if other, ok := seen[fp]; ok {
			t.Errorf("%+v and %+v have the same fingerprint", q, other)
		}
		seen[fp] = q
	}
	dbtest.CheckFTS(t, d)
}

func TestLongTitles(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	books := make([]testBook, 9)
	for i := range books {
		books[i].Title = strings.Repeat("😀", 499-i%2) + string(rune('a'+i))
	}
	list := addBooks(t, d, books...)
	wantIDs(t, "titles that differ late", ids(pages(t, h, "/books?sort=title", 2)), list...)
	dbtest.CheckFTS(t, d)
}

func TestSortOrdersUseIndexes(t *testing.T) {
	d := dbtest.New(t)
	plan := func(q string) (plan string) {
		err := each(t.Context(), d.Read(), func(rows *sql.Rows) error {
			var a, b, c int
			var detail string
			err := rows.Scan(&a, &b, &c, &detail)
			plan += detail + "\n"
			return err
		}, "EXPLAIN QUERY PLAN "+q)
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	for q, index := range map[string]string{
		"SELECT b.id FROM books b ORDER BY " + createdKey + " DESC, b.id DESC LIMIT 9":                                                     "idx_books_newest",
		"SELECT b.id FROM books b WHERE (" + createdKey + ", b.id) < ('x', 1) ORDER BY " + createdKey + " DESC, b.id DESC LIMIT 9":         "idx_books_newest",
		"SELECT b.id FROM books b ORDER BY " + titleKey + " COLLATE NOCASE, b.id LIMIT 9":                                                  "idx_books_title",
		"SELECT b.id FROM books b WHERE (" + titleKey + " COLLATE NOCASE, b.id) > ('x', 1) ORDER BY " + titleKey + " COLLATE NOCASE, b.id": "idx_books_title",
		"SELECT b.id FROM books b WHERE b.language IN ('x') ORDER BY " + createdKey + " DESC, b.id DESC LIMIT 9":                           "idx_books_language",
		"SELECT b.id FROM books b WHERE b.publisher IN ('x') ORDER BY " + createdKey + " DESC, b.id DESC LIMIT 9":                          "idx_books_publisher",
		languageNames.sql(1):                            "COVERING INDEX idx_books_language",
		publisherNames.sql(1):                           "COVERING INDEX idx_books_publisher",
		"SELECT b.id FROM books b WHERE b.series = 'x'": "idx_books_series",
	} {
		if p := plan(q); !strings.Contains(p, index) || strings.Contains(p, "TEMP B-TREE") {
			t.Errorf("%s\ndoes not use %s:\n%s", q, index, p)
		}
	}
}
