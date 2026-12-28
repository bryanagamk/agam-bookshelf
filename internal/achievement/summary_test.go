package achievement

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// get returns the achievements on that day, for the current user.
func (a *api) get(day string) (got achievements) {
	a.Helper()
	rec := a.do("GET", "/achievements?today="+day, "")
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" {
		a.Fatalf("%d %s, %v", rec.Code, rec.Body, err)
	}
	return got
}

// earned returns the badges that are earned, "id day; id day".
func (got achievements) earned() string {
	var list []string
	for _, b := range got.Badges {
		if b.EarnedOn != nil {
			list = append(list, b.ID+" "+*b.EarnedOn)
		}
	}
	return strings.Join(list, "; ")
}

func (a *api) wantEarned(want string) {
	a.Helper()
	if got := a.get(today).earned(); got != want {
		a.Errorf("earned %q, want %q", got, want)
	}
}

// addBooks adds public books of ten pages each to a series, numbered from 1, and
// returns their ids.
func (a *api) addBooks(series string, titles ...string) (ids []int) {
	a.Helper()
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		for i, title := range titles {
			var id int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO books (title, series, series_index, storage_key, file_size_bytes, file_sha256, page_count, uploaded_by)
				VALUES (?1, ?2, ?3, 'k', 1, ?2 || ?3, 10, 2) RETURNING id`, title, series, i+1).Scan(&id); err != nil {
				return err
			}
			if err := db.BooksFTS.Insert(ctx, tx, id); err != nil {
				return err
			}
			ids = append(ids, int(id))
		}
		return nil
	})
	return ids
}

// status sets the status of a book, as progress does, but does not call Finished.
func (a *api) status(book int, status string) {
	a.Helper()
	a.exec(fmt.Sprintf(`INSERT OR REPLACE INTO reading_progress (user_id, book_id, status, client_updated_at) VALUES (%d, %d, '%s', '2026-12-26')`, a.user.ID, book, status))
}

// The answer of §3.3 of the design, from the records that lead to it.
func TestDesign(t *testing.T) {
	a := newAPI(t)
	series := a.addBooks("Juru Peta Selat", "Satu", "Dua", "Tiga", "Mercu di Ujung Karang")
	for i, book := range series[:3] { // finished before pages were recorded
		a.exec(fmt.Sprintf("INSERT INTO book_reads (user_id, book_id, finished_day, celebrated) VALUES (1, %d, '2026-12-0%d', 1)", book, 4+i))
	}
	for day := 14; day <= 22; day++ {
		a.want(204, reading(noBook, fmt.Sprintf("2026-12-%d", day), pageList(1, 80)), "")
	}
	a.wantEarned("first_book 2026-12-04; streak_7 2026-12-20")
	a.want(204, reading(noBook, "2026-12-26", pageList(1, 5)), "")
	a.want(204, reading(open, "2026-12-26", pageList(86, 92)), "")
	a.want(204, reading(noBook, "2026-12-25", "1"), "")
	a.want(204, reading(noBook, "2026-12-24", pageList(1, 300)), "")
	for day := 9; day <= 29; day++ { // a device that was offline since then
		a.want(204, reading(noBook, fmt.Sprintf("2026-11-%02d", day), "1"), "")
	}
	want := `{
	  "today": "2026-12-26",
	  "goal": 20,
	  "pages_today": 12,
	  "goal_celebrated": false,
	  "streak": 12,
	  "longest_streak": 21,
	  "week": ["read", "read", "rest", "read", "read", "read", "none"],
	  "badges": [
	    { "id": "first_book",  "earned_on": "2026-12-04", "current": 1,    "target": 1 },
	    { "id": "streak_7",    "earned_on": "2026-12-20", "current": 7,    "target": 7 },
	    { "id": "pages_1000",  "earned_on": "2026-12-24", "current": 1000, "target": 1000 },
	    { "id": "series",      "earned_on": null,         "current": 3,    "target": 4 },
	    { "id": "streak_30",   "earned_on": null,         "current": 12,   "target": 30 },
	    { "id": "streak_100",  "earned_on": null,         "current": 12,   "target": 100 }
	  ],
	  "next_badge": "series",
	  "series": { "name": "Juru Peta Selat", "next_book": { "id": ` + fmt.Sprint(series[3]) + `, "title": "Mercu di Ujung Karang" } },
	  "finished": null
	}`
	a.wantAnswer(today, want)
}

func (a *api) wantAnswer(day, want string) {
	a.Helper()
	var x, y any
	rec := a.do("GET", "/achievements?today="+day, "")
	if err := json.Unmarshal([]byte(want), &x); err != nil {
		a.Fatal(err)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &y); err != nil || !reflect.DeepEqual(x, y) {
		a.Errorf("got %d %s\nwant %s", rec.Code, rec.Body, want)
	}
}

func TestNewUser(t *testing.T) {
	a := newAPI(t)
	a.wantAnswer(today, `{"today":"2026-12-26","goal":20,"pages_today":0,"goal_celebrated":false,"streak":0,"longest_streak":0,
		"week":["none","none","none","none","none","none","none"],"badges":[
			{"id":"first_book","earned_on":null,"current":0,"target":1},{"id":"streak_7","earned_on":null,"current":0,"target":7},
			{"id":"pages_1000","earned_on":null,"current":0,"target":1000},{"id":"series","earned_on":null,"current":0,"target":null},
			{"id":"streak_30","earned_on":null,"current":0,"target":30},{"id":"streak_100","earned_on":null,"current":0,"target":100}],
		"next_badge":"first_book","series":null,"finished":null}`)
}

func TestNextBadge(t *testing.T) {
	a := newAPI(t)
	next := func(want string) {
		t.Helper()
		got := a.get(today).NextBadge
		if got == nil && want != "" || got != nil && *got != want {
			t.Errorf("next badge %v, want %q", got, want)
		}
	}
	a.exec("INSERT INTO badges VALUES (1, 'first_book', '2026-12-01'), (1, 'streak_7', '2026-12-01')")
	next("pages_1000") // all others are at 0 too, or have no series
	a.want(204, reading(noBook, today, "1"), "")
	next("streak_30") // 1/30 against 1/1000
	a.exec("INSERT INTO badges VALUES (1, 'pages_1000', '2026-12-01'), (1, 'streak_30', '2026-12-01')")
	next("streak_100")
	a.exec("INSERT INTO badges VALUES (1, 'streak_100', '2026-12-01')")
	next("series") // the only one that is left, although there is none
	a.exec("INSERT INTO badges VALUES (1, 'series', '2026-12-01')")
	next("")
	if got := a.get(today); got.Badges[3].Current != 1 || *got.Badges[3].Target != 1 || got.Badges[5].Current != 100 {
		t.Errorf("%+v", got.Badges)
	}
}

// Which books are read to the end, on which day and in how many days (§5.6). The book
// open has 432 pages and short has 10.
func TestFinished(t *testing.T) {
	a := newAPI(t)
	for name, c := range map[string]struct {
		setup   string
		status  string
		records []string
		want    string // finished_day and days
	}{
		"marked as finished only":      {"", "finished", nil, ""},
		"jumped to the end":            {"", "finished", []string{reading(short, today, "10")}, ""},
		"less than half":               {"", "finished", []string{reading(short, today, "1,2,3"), reading(short, "2026-12-25", "3,10")}, ""},
		"half":                         {"", "finished", []string{reading(short, today, "1,2,3"), reading(short, "2026-12-18", "3,4,10")}, "2026-12-26 9"},
		"all in one day":               {"", "finished", []string{reading(short, "2026-12-25", pageList(1, 10))}, "2026-12-25 1"},
		"not finished yet":             {"", "reading", []string{reading(short, today, pageList(1, 10))}, ""},
		"the same pages again":         {"", "finished", []string{reading(short, today, "1,2,3"), reading(short, "2026-12-25", "1,2,3")}, ""},
		"begun before":                 {"INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 2, 4)", "finished", []string{reading(short, today, "4,10")}, "2026-12-26 null"},
		"begun before, less than half": {"INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 2, 3)", "finished", []string{reading(short, today, "3,10")}, ""},
		"begun before, no day":         {"INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 2, 10)", "finished", nil, ""},
		"opened before at page 1":      {"INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 2, 1)", "finished", []string{reading(short, today, pageList(2, 5))}, "2026-12-26 1"},
		"position beyond the end":      {"INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 2, 5000)", "finished", []string{reading(short, today, "1")}, "2026-12-26 null"},
		"finished before":              {"INSERT INTO book_reads (user_id, book_id, finished_day) VALUES (1, 2, '2026-12-01')", "finished", []string{reading(short, today, pageList(1, 10))}, "2026-12-01 null"},
		// Stored while the user did not see the book, so that nobody checked them.
		"pages beyond the end":      {"INSERT INTO reading_days VALUES (1, '2026-12-20', 2, '1-4,11-90', 84)", "finished", nil, ""},
		"only pages beyond the end": {"INSERT INTO reading_days VALUES (1, '2026-12-20', 2, '11-90', 80); INSERT INTO reading_days VALUES (1, '2026-12-21', 2, '1-5', 5)", "finished", nil, "2026-12-21 1"},
		"no pages":                  {"UPDATE books SET page_count = 0 WHERE id = 2; INSERT INTO reading_days VALUES (1, '2026-12-20', 2, '1', 1)", "finished", nil, ""},
	} {
		// The status before the records, after them, and only getAchievements looks.
		for _, order := range []string{"status first", "records first", "get"} {
			a.exec("DELETE FROM reading_days; DELETE FROM book_reads; DELETE FROM badges; DELETE FROM reading_progress; UPDATE books SET page_count = 10 WHERE id = 2")
			if c.setup != "" {
				a.exec(c.setup)
			}
			if order == "status first" {
				a.status(short, c.status)
			}
			if order == "get" {
				a.exec("ALTER TABLE badges RENAME TO away") // so that no evaluation succeeds
			}
			for _, body := range c.records {
				a.want(204, body, "")
			}
			if order == "get" {
				a.exec("ALTER TABLE away RENAME TO badges")
			}
			if order != "status first" {
				a.status(short, c.status)
			}
			badge := a.get(today).earned()
			var got string
			err := a.db.Read().QueryRowContext(t.Context(), "SELECT finished_day || ' ' || coalesce(days, 'null') FROM book_reads WHERE user_id = 1 AND book_id = 2 AND finished_day IS NOT NULL").Scan(&got)
			if err != nil && err != sql.ErrNoRows || got != c.want {
				t.Errorf("%s, %s: %q, %v, want %q", name, order, got, err, c.want)
			}
			wantBadge := ""
			if day, _, ok := strings.Cut(c.want, " "); ok {
				wantBadge = "first_book " + day
			}
			if badge != wantBadge {
				t.Errorf("%s, %s: earned %q, want %q", name, order, badge, wantBadge)
			}
		}
	}
}

func TestSeriesBadge(t *testing.T) {
	a := newAPI(t)
	b := a.addBooks("Biru", "B1", "B2", "B3")
	c := a.addBooks("Cokelat", "C1", "C2")
	a.addBooks("Tunggal", "T1") // too short
	finish := func(book int, day string) {
		t.Helper()
		a.status(book, "finished")
		a.want(204, reading(book, day, pageList(1, 10)), "")
	}
	series := func(name, title string, current, target int) {
		t.Helper()
		got := a.get(today)
		if s, b := got.Series, got.Badges[3]; s == nil || s.Name != name || s.NextBook.Title != title || b.Current != current || *b.Target != target {
			t.Errorf("series %+v, %+v, want %s, %s, %d of %d", s, b, name, title, current, target)
		}
	}
	series("Cokelat", "C1", 0, 2)
	finish(b[1], "2026-12-20")
	series("Biru", "B1", 1, 3) // two are left in both, but one is read
	a.status(c[0], "finished") // only marked
	series("Biru", "B1", 1, 3)
	finish(c[1], "2026-12-22")
	series("Cokelat", "C1", 1, 2)
	a.want(204, reading(c[0], "2026-12-21", pageList(1, 10)), "")
	a.wantEarned("first_book 2026-12-20; series 2026-12-22") // the last book of the series, not the last record
	if got := a.get(today); got.Series != nil {
		t.Errorf("%+v", got.Series)
	}
}

// A badge can also be missing until a series changes; getAchievements adds it, once.
func TestSeriesChanged(t *testing.T) {
	a := newAPI(t)
	b := a.addBooks("Biru", "B1", "B2", "B3")
	for i, book := range b[:2] {
		a.status(book, "finished")
		a.want(204, reading(book, fmt.Sprintf("2026-12-2%d", i), pageList(1, 10)), "")
	}
	a.wantEarned("first_book 2026-12-20")
	a.exec(fmt.Sprintf("UPDATE books SET series = 'Lain' WHERE id = %d; %s", b[2], reindex))
	a.wantEarned("first_book 2026-12-20; series 2026-12-21")
	a.exec(fmt.Sprintf("UPDATE books SET series = 'Biru' WHERE id = %d; %s", b[2], reindex))
	a.wantEarned("first_book 2026-12-20; series 2026-12-21")
}

// reindex is for changes of a series without package book.
const reindex = "INSERT INTO books_fts(books_fts) VALUES ('rebuild')"

// Nothing that was reached goes when the books go, are hidden or change their series.
func TestAchievementsStay(t *testing.T) {
	for name, change := range map[string]func(a *api, books []int){
		"deleted": func(a *api, books []int) {
			for _, id := range books {
				a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteBook(ctx, tx, int64(id)) })
			}
		},
		"private":      func(a *api, _ []int) { a.exec("UPDATE books SET is_private = 1") },
		"other series": func(a *api, _ []int) { a.exec("UPDATE books SET series = '', series_index = NULL; " + reindex) },
		"unread":       func(a *api, _ []int) { a.exec("UPDATE reading_progress SET status = 'unread'") },
		"a new book":   func(a *api, _ []int) { a.exec("UPDATE books SET series = 'Biru' WHERE id = 1; " + reindex) },
	} {
		a := newAPI(t)
		books := a.addBooks("Biru", "B1", "B2")
		for i, book := range books {
			a.status(book, "finished")
			a.want(204, reading(book, fmt.Sprintf("2026-12-2%d", 5+i), pageList(1, 10)), "")
		}
		before := a.get(today)
		if before.earned() != "first_book 2026-12-25; series 2026-12-26" || before.PagesToday != 10 || before.Streak != 2 {
			t.Fatalf("%+v", before)
		}
		change(a, books)
		after := a.get(today)
		if name == "deleted" || name == "private" {
			if after.Finished != nil {
				t.Errorf("%s: %+v", name, after.Finished)
			}
		}
		before.Finished, after.Finished = nil, nil
		if !reflect.DeepEqual(before, after) {
			t.Errorf("%s: %+v, before %+v", name, after, before)
		}
	}
}

// Books of others that are private, and deleted ones, are neither counted nor named.
// That is also so if the user has read them before.
func TestNothingOfHiddenBooks(t *testing.T) {
	a := newAPI(t)
	b := a.addBooks("Biru", "Rahasia", "B2", "B3")
	for _, book := range []int{b[0], b[1]} {
		a.status(book, "finished")
		a.want(204, reading(book, "2026-12-2"+fmt.Sprint(5+book-b[0]), pageList(1, 10)), "")
	}
	a.exec("UPDATE book_reads SET celebrated = 1 WHERE book_id <> " + fmt.Sprint(b[0]))
	if got := a.get(today); got.Finished == nil || got.Finished.Book.Title != "Rahasia" || *got.Badges[3].Target != 3 {
		t.Fatalf("%+v", got)
	}
	a.exec(fmt.Sprintf("UPDATE books SET is_private = 1 WHERE id = %d", b[0]))
	got := a.get(today)
	if got.Finished != nil || *got.Badges[3].Target != 2 || got.Badges[3].Current != 1 || got.Series.NextBook.Title != "B3" {
		t.Errorf("%+v", got)
	}
	if rec := a.do("GET", "/achievements?today="+today, ""); strings.Contains(rec.Body.String(), "Rahasia") {
		t.Error(rec.Body)
	}
	// Nor does a hidden book become finished, which would tell its length.
	a.status(hidden, "finished")
	a.want(204, reading(hidden, today, pageList(1, 432)), "")
	a.get(today)
	var finished int
	if err := a.db.Read().QueryRowContext(t.Context(), "SELECT count(*) FROM book_reads WHERE book_id = 3").Scan(&finished); err != nil || finished != 0 {
		t.Errorf("%d, %v", finished, err)
	}
	// Once it is there for all, it does.
	a.exec("UPDATE books SET is_private = 0 WHERE id = 3")
	if got := a.get(today); got.Finished == nil || got.Finished.Book.ID != hidden {
		t.Errorf("%+v", got.Finished)
	}
}

func TestCelebrateBook(t *testing.T) {
	a := newAPI(t)
	b := a.addBooks("Biru", "B1", "B2", "B3", "B4")
	a.exec(fmt.Sprintf("UPDATE books SET series_index = NULL WHERE id = %d", b[0])) // without a number: last
	finish := func(book int, days ...string) {
		t.Helper()
		a.status(book, "finished")
		for _, day := range days {
			a.want(204, reading(book, day, pageList(1, 10)), "")
		}
	}
	want := func(day, title string, days int, next string) {
		t.Helper()
		f := a.get(day).Finished
		if title == "" {
			if f != nil {
				t.Errorf("%s: %+v", day, f)
			}
			return
		}
		if f == nil || f.Book.Title != title || f.Days == nil || *f.Days != days || (next == "") != (f.NextInSeries == nil) || next != "" && f.NextInSeries.Title != next {
			t.Errorf("%s: %+v, want %s, %d days, next %s", day, f, title, days, next)
		}
	}
	mark := func(book int) { a.wantUpdate(204, fmt.Sprintf(`{"celebrated_book_id":%d}`, book), "") }
	want(today, "", 0, "")
	finish(b[1], "2026-12-20")
	a.want(204, reading(b[2], "2026-12-17", pageList(1, 4)), "") // less than half
	finish(b[2], "2026-12-25")
	a.status(b[3], "finished") // only marked, so it is not next
	want(today, "B3", 9, "B1")
	mark(b[3]) // not read to the end
	mark(open)
	mark(noBook)
	mark(hidden)
	want(today, "B3", 9, "B1")
	mark(b[2])
	mark(b[2])
	want(today, "B2", 1, "B1") // B3 and B4 have the status
	a.now = a.now.AddDate(0, 0, 1)
	want("2026-12-27", "B2", 1, "B1")
	a.now = a.now.AddDate(0, 0, 1)
	want("2026-12-28", "", 0, "") // 8 days after
	finish(b[0], "2026-12-28")
	want("2026-12-28", "B1", 1, "") // the last one
	finish(short, "2026-12-28")
	mark(b[0])
	mark(short)
	want("2026-12-28", "", 0, "")
	finish(short, "2026-12-27") // again
	want("2026-12-28", "", 0, "")
}

func (a *api) wantUpdate(status int, body, text string) {
	a.Helper()
	rec := a.do("PATCH", "/achievements", body)
	if rec.Code != status || !strings.Contains(rec.Body.String(), text) || status == 204 && rec.Body.Len() > 0 {
		a.Errorf("%s: %d %s, want %d %s", body, rec.Code, rec.Body, status, text)
	}
}

func TestUpdate(t *testing.T) {
	a := newAPI(t)
	check := func(goal int, celebrated bool) {
		t.Helper()
		if got := a.get(today); got.Goal != goal || got.GoalCelebrated != celebrated {
			t.Errorf("goal %d, celebrated %v", got.Goal, got.GoalCelebrated)
		}
	}
	for _, goal := range goals {
		a.wantUpdate(204, fmt.Sprintf(`{"goal":%d}`, goal), "")
		check(goal, false)
	}
	a.wantUpdate(204, `{"goal_celebrated_on":"2026-12-25"}`, "")
	check(50, false)
	a.wantUpdate(204, `{"goal":5,"goal_celebrated_on":"2026-12-26","celebrated_book_id":999}`, "")
	check(5, true)
	a.wantUpdate(204, `{"goal_celebrated_on":"2026-12-25"}`, "") // late
	check(5, true)
	a.wantUpdate(204, `{"goal_celebrated_on":"2026-12-27"}`, "") // further east
	check(5, true)
	a.user.ID = 2
	check(20, false)
	a.user.ID = 1

	const allowed = "harus antara 2026-09-27 dan 2026-12-27"
	for body, text := range map[string]string{
		`{}`:                                  `{"celebrated_book_id":"isi salah satu field","goal":"isi salah satu field","goal_celebrated_on":"isi salah satu field"}`,
		`{"goal":20,"celebrated_book_id":0}`:  `{"celebrated_book_id":"harus minimal 1"}`, // nothing of it is stored
		`{"goal":0}`:                          `{"goal":"harus 5, 10, 20, 30, atau 50"}`,
		`{"goal":25}`:                         `{"goal":"harus`,
		`{"goal":null}`:                       `{"goal":"tidak boleh null"}`,
		`{"goal":"20"}`:                       `{"goal":"tipe data salah"}`,
		`{"goal_celebrated_on":"2026-12-28"}`: allowed,
		`{"goal_celebrated_on":"2026-09-26"}`: allowed,
		`{"goal_celebrated_on":"hari ini"}`:   `harus berupa tanggal`,
		`{"streak":100}`:                      `{"streak":"field tidak dikenal"}`,
	} {
		a.wantUpdate(422, body, text)
	}
	a.wantUpdate(400, `{`, "bad_request")
	check(5, true)
}

// Several devices mark the same celebrations at the same moment, while others change the goal.
func TestCelebrateInParallel(t *testing.T) {
	a := newAPI(t)
	a.status(short, "finished")
	a.want(204, reading(short, today, pageList(1, 10)), "")
	if got := a.get(today); got.Finished == nil || got.GoalCelebrated {
		t.Fatalf("%+v", got)
	}
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Go(func() {
			body := []string{`{"goal_celebrated_on":"2026-12-26"}`, `{"goal_celebrated_on":"2026-12-25"}`, `{"celebrated_book_id":2}`, `{"goal":30}`}[i%4]
			if rec := a.do("PATCH", "/achievements", body); rec.Code != 204 {
				t.Errorf("%s: %d %s", body, rec.Code, rec.Body)
			}
		})
	}
	wg.Wait()
	if got := a.get(today); got.Finished != nil || !got.GoalCelebrated || got.Goal != 30 {
		t.Errorf("%+v", got)
	}
}

// Two devices ask at once for what nobody has stored yet.
func TestFirstGetInParallel(t *testing.T) {
	a := newAPI(t)
	a.exec("INSERT INTO book_reads (user_id, book_id, finished_day, celebrated) VALUES (1, 1, '2026-12-01', 1)")
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			rec := a.do("GET", "/achievements?today="+today, "")
			if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"first_book","earned_on":"2026-12-01"`) {
				t.Errorf("%d %s", rec.Code, rec.Body)
			}
		})
	}
	wg.Wait()
}

func TestToday(t *testing.T) {
	a := newAPI(t) // 10:00 UTC on the 26th
	for query, want := range map[string]string{
		"":                                `{"today":"wajib diisi"}`,
		"?today=":                         `{"today":"wajib diisi"}`,
		"?today=2026-12-24":               `{"today":"harus antara 2026-12-25 dan 2026-12-27"}`,
		"?today=2026-12-28":               `{"today":"harus antara 2026-12-25 dan 2026-12-27"}`,
		"?today=2026-12-32":               `{"today":"harus berupa tanggal, mis. 2026-12-26"}`,
		"?today=2026-12-26T00%3A00%3A00Z": `{"today":"harus berupa tanggal`,
	} {
		if rec := a.do("GET", "/achievements"+query, ""); rec.Code != 422 || !strings.Contains(rec.Body.String(), want) {
			t.Errorf("%s: %d %s", query, rec.Code, rec.Body)
		}
	}
	if rec := a.do("GET", "/achievements?today=%zz", ""); rec.Code != 400 {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
	a.want(204, reading(open, "2026-12-26", "1,2"), "")
	for day, pages := range map[string]int{"2026-12-25": 0, "2026-12-26": 2, "2026-12-27": 0} {
		if got := a.get(day); got.Today != day || got.PagesToday != pages || got.Streak != 1 {
			t.Errorf("%s: %+v", day, got)
		}
	}
	a.now = a.now.Add(2 * time.Hour) // 12:00 UTC: the 25th is over everywhere
	if rec := a.do("GET", "/achievements?today=2026-12-25", ""); rec.Code != 422 {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

// While somebody else writes, an answer that has nothing to store does not wait.
func TestGetDoesNotWrite(t *testing.T) {
	a := newAPI(t)
	a.addBooks("Biru", "B1", "B2")
	a.status(short, "finished")
	a.status(open, "finished") // only marked: looked at each time
	a.want(204, reading(short, today, pageList(1, 10)), "")
	a.want(204, reading(open, today, "1"), "")
	version := func(ctx context.Context, tx *sql.Tx) (n int) {
		if err := tx.QueryRowContext(ctx, "SELECT total_changes()").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		before := version(ctx, tx)
		for range 3 {
			short, cancel := context.WithTimeout(ctx, 5*time.Second)
			rec := httptest.NewRecorder()
			a.h.ServeHTTP(rec, httptest.NewRequestWithContext(short, "GET", "/achievements?today="+today, bytes.NewReader(nil)))
			cancel()
			if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"first_book","earned_on":"2026-12-26"`) {
				t.Errorf("%d %s", rec.Code, rec.Body)
			}
		}
		if after := version(ctx, tx); after != before {
			t.Errorf("%d changes", after-before)
		}
		return nil
	})
}

// Records in a random order: no number ever goes down, no badge changes its day, and in
// the end the order made no difference to the numbers.
func TestLateRecordsNeverShrink(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 6))
	for range 3 {
		var sent []string
		for day := range 60 {
			if r.IntN(5) == 0 {
				continue
			}
			date := time.Date(2026, 10, 28+day, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
			for range 1 + r.IntN(2) {
				from := 1 + r.IntN(400)
				sent = append(sent, reading([]int{open, noBook, deleted}[r.IntN(3)], date, pageList(from, from+r.IntN(30))))
			}
		}
		var final []string
		for range 2 {
			a := newAPI(t)
			a.status(open, "finished")
			r.Shuffle(len(sent), func(i, j int) { sent[i], sent[j] = sent[j], sent[i] })
			var last achievements
			for i, body := range sent {
				a.want(204, body, "")
				got := a.get(today)
				if i > 0 {
					ok := got.Streak >= last.Streak && got.LongestStreak >= last.LongestStreak && got.PagesToday >= last.PagesToday
					for n, b := range last.Badges {
						ok = ok && got.Badges[n].Current >= b.Current && (b.EarnedOn == nil || got.Badges[n].EarnedOn != nil && *b.EarnedOn == *got.Badges[n].EarnedOn)
					}
					if !ok {
						t.Fatalf("after %s: %+v, before %+v", body, got, last)
					}
				}
				last = got
			}
			final = append(final, fmt.Sprint(last.Streak, last.LongestStreak, last.PagesToday, last.Week, last.Badges[1].Current, last.Badges[2].Current, last.Badges[4].Current))
		}
		if final[0] != final[1] {
			t.Errorf("%s, in another order %s", final[0], final[1])
		}
	}
}

func TestAchievementsUserGone(t *testing.T) {
	a := newAPI(t)
	a.exec("INSERT INTO book_reads (user_id, book_id, finished_day) VALUES (1, 1, '2026-12-01')")
	a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteUser(ctx, tx, 1) })
	for range 2 {
		if rec := a.do("GET", "/achievements?today="+today, ""); rec.Code != 401 || !strings.Contains(rec.Body.String(), `"unauthorized"`) {
			t.Errorf("%d %s", rec.Code, rec.Body)
		}
		a.wantUpdate(401, `{"goal":5}`, `"unauthorized"`)
		a.user = auth.User{} // not signed in
	}
}

// What was read is stored even if working out the badges fails; they are added later.
func TestRecordDespiteErrors(t *testing.T) {
	a := newAPI(t)
	a.status(short, "finished")
	a.exec("ALTER TABLE badges RENAME TO away")
	a.want(204, reading(short, today, pageList(1, 10)), "")
	a.wantStored("1 2026-12-26 2 1-10 10")
	if !strings.Contains(a.log.String(), "achievements were not evaluated") {
		t.Errorf("log: %s", a.log.String())
	}
	if rec := a.do("GET", "/achievements?today="+today, ""); rec.Code != 500 {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
	a.exec("ALTER TABLE away RENAME TO badges")
	a.wantEarned("first_book 2026-12-26")
	a.exec("ALTER TABLE users RENAME TO people")
	a.wantUpdate(500, `{"goal":5}`, `"internal_error"`)
	a.exec("ALTER TABLE people RENAME TO users")
}

// badgesStored returns what is in the table, without asking getAchievements, which would
// add what is missing.
func (a *api) badgesStored() (list string) {
	a.Helper()
	if err := a.db.Read().QueryRowContext(a.Context(), "SELECT coalesce(group_concat(badge || ' ' || day, '; '), '') FROM (SELECT * FROM badges ORDER BY badge)").Scan(&list); err != nil {
		a.Fatal(err)
	}
	return list
}

// A record looks only at its own book for a new finish, however many others are marked
// as finished, because all other writers wait for it. The badges are for everything.
func TestRecordLooksAtItsBookOnly(t *testing.T) {
	a := newAPI(t)
	others := a.addBooks("Biru", "B1", "B2", "B3")
	for _, book := range others {
		a.status(book, "finished")
		// Whoever reads this row fails.
		a.exec(fmt.Sprintf("INSERT INTO reading_days VALUES (1, '2026-12-01', %d, '9-1', 1)", book))
	}
	done := a.addBooks("Cokelat", "C1", "C2")
	for _, book := range done { // the badge for them is missing, as after a change of the series
		a.exec(fmt.Sprintf("INSERT INTO book_reads (user_id, book_id, finished_day, celebrated) VALUES (1, %d, '2026-12-10', 1)", book))
	}
	for day := 20; day <= 25; day++ {
		a.want(204, reading(noBook, fmt.Sprintf("2026-12-%d", day), pageList(1, 100)), "")
	}
	if got, want := a.badgesStored(), "first_book 2026-12-10; series 2026-12-10"; got != want {
		t.Errorf("stored %q, want %q", got, want)
	}
	a.want(204, reading(noBook, today, pageList(1, 400)), "") // the seventh day, and 1,003 pages
	if got, want := a.badgesStored(), "first_book 2026-12-10; pages_1000 2026-12-26; series 2026-12-10; streak_7 2026-12-26"; got != want {
		t.Errorf("stored %q, want %q", got, want)
	}
	// Its own book is still looked at.
	a.status(short, "finished")
	a.want(204, reading(short, today, pageList(1, 10)), "")
	if a.log.Len() > 0 {
		t.Errorf("log: %s", a.log.String())
	}
	a.exec("UPDATE reading_days SET pages = '1-9', page_count = 9 WHERE pages = '9-1'")
	finished := func() (n int) {
		if err := a.db.Read().QueryRowContext(t.Context(), "SELECT count(*) FROM book_reads WHERE finished_day IS NOT NULL").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := finished(); n != 3 {
		t.Errorf("%d books are finished, want 3", n)
	}
	a.get(today) // adds the others
	if n := finished(); n != 6 {
		t.Errorf("%d books are finished, want 6", n)
	}
}

// What was worked out is answered even if it cannot be stored.
func TestGetDespiteFailedWrite(t *testing.T) {
	a := newAPI(t)
	a.exec(`INSERT INTO book_reads (user_id, book_id, finished_day, celebrated) VALUES (1, 1, '2026-12-01', 1);
		INSERT INTO reading_days VALUES (1, '2026-12-26', 1, '1-3', 3);
		CREATE TRIGGER stop BEFORE INSERT ON badges BEGIN SELECT raise(ABORT, 'no'); END`)
	if got := a.get(today); got.earned() != "first_book 2026-12-01" || got.PagesToday != 3 || got.Streak != 1 {
		t.Errorf("%+v", got)
	}
	if !strings.Contains(a.log.String(), "achievements were not stored") {
		t.Errorf("log: %s", a.log.String())
	}
	a.log.Reset()
	a.exec("DROP TRIGGER stop")

	// A client that is gone while it waits for another writer is not such an error.
	a.write(func(ctx context.Context, _ *sql.Tx) error {
		gone, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
		defer cancel()
		rec := httptest.NewRecorder()
		a.h.ServeHTTP(rec, httptest.NewRequestWithContext(gone, "GET", "/achievements?today="+today, nil))
		if rec.Code == 200 || strings.Contains(a.log.String(), "ERROR") {
			t.Errorf("%d %s, log %s", rec.Code, rec.Body, a.log.String())
		}
		return nil
	})
	a.wantEarned("first_book 2026-12-01")
	if got := a.badgesStored(); got != "first_book 2026-12-01" {
		t.Errorf("stored %q", got)
	}
}

// Migration 0109 on a database with records: it must not finish a book, nor give a badge
// or count a page that the records do not give.
func TestBookReadsAgain(t *testing.T) {
	a := newAPI(t)
	again, err := os.ReadFile("../db/migrations/0109_book_reads_again.sql")
	if err != nil {
		t.Fatal(err)
	}
	position := func(book, page int, status string) {
		a.exec(fmt.Sprintf(`INSERT OR REPLACE INTO reading_progress (user_id, book_id, page, status, client_updated_at) VALUES (1, %d, %d, '%s', '2026-12-25 10:00:00')`, book, page, status))
	}
	// A jump to the end of a book, which finishes it for the position only.
	a.want(204, reading(open, today, "432"), "")
	position(open, 432, "finished")
	// The first half was read before, and all of it was recorded again.
	a.exec("INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 2, 4)")
	a.want(204, reading(short, today, "1,2,3,4"), "")
	position(short, 4, "reading")

	before := a.get(today)
	a.exec(string(again))
	after := a.get(today)
	if !reflect.DeepEqual(before, after) || after.PagesToday != 5 || after.earned() != "" {
		t.Errorf("before %+v\nafter  %+v", before, after)
	}
	// Four different pages of ten are not half of the book, however often they were read; five are.
	position(short, 10, "finished")
	a.wantEarned("")
	a.want(204, reading(short, today, "10"), "")
	a.wantEarned("first_book " + today)
}

// What was finished between 0108 and the app that records days does give the badge, once.
func TestBookReadsAgainWithoutRecords(t *testing.T) {
	a := newAPI(t)
	again, err := os.ReadFile("../db/migrations/0109_book_reads_again.sql")
	if err != nil {
		t.Fatal(err)
	}
	a.exec(`INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, 1, 100);
		INSERT INTO reading_progress (user_id, book_id, page, status, client_updated_at) VALUES (1, 1, 432, 'finished', '2026-12-25 10:00:00')`)
	a.wantEarned("")
	for range 2 {
		a.exec(string(again))
		got := a.get(today)
		if got.earned() != "first_book 2026-12-25" || got.Finished != nil || got.PagesToday != 0 || got.Streak != 0 {
			t.Errorf("%+v", got)
		}
	}
}

// Marking books as finished without reading them gives no badge, also not for a whole series.
func TestBookReadsAgainOnlyMarked(t *testing.T) {
	again, err := os.ReadFile("../db/migrations/0109_book_reads_again.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name  string
		pages []int // where each book of the series is, of 10 pages
		want  string
	}{
		{"one", []int{1}, ""},
		{"whole series", []int{1, 1, 1}, ""},
		{"all but the last", []int{1, 1, 10}, "first_book 2026-12-25"},
		{"just under half", []int{4, 4, 4}, ""},
		{"exactly half", []int{5, 5, 5}, "first_book 2026-12-25; series 2026-12-25"},
		{"more than half", []int{6, 10, 9}, "first_book 2026-12-25; series 2026-12-25"},
	} {
		t.Run(test.name, func(t *testing.T) {
			a := newAPI(t)
			ids := a.addBooks("Trilogi", "Satu", "Dua", "Tiga")
			for i, page := range test.pages {
				a.exec(fmt.Sprintf(`INSERT INTO reading_progress (user_id, book_id, page, status, client_updated_at) VALUES (1, %d, %d, 'finished', '2026-12-25 10:00:00')`, ids[i], page))
			}
			for range 2 {
				a.exec(string(again))
				a.wantEarned(test.want)
			}
		})
	}
}
