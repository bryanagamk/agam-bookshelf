package achievement

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

const (
	today = "2026-12-26"
	// The books of newAPI. noBook never existed.
	open, short, hidden, deleted, noBook = 1, 2, 3, 4, 999
)

// api serves the routes to user 1, a reader, at 10:00 UTC. All books have 432 pages,
// except short with 10; the hidden one belongs to user 2 and has 432 as well.
type api struct {
	*testing.T
	db   *db.DB
	h    http.Handler
	user auth.User // the zero value is not logged in
	now  time.Time
	log  bytes.Buffer
}

func newAPI(t *testing.T) *api {
	t.Helper()
	a := &api{T: t, db: dbtest.NewFile(t), user: auth.User{ID: 1, Role: auth.RoleReader}, now: time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)}
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO users (email, password_hash, role) VALUES ('a@example.com', '', 'reader'), ('b@example.com', '', 'contributor'), ('c@example.com', '', 'admin');
			INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count, uploaded_by, is_private) VALUES
				(1, 'Satu', 'k', 1, '1', 432, 2, 0), (2, 'Dua', 'k', 1, '2', 10, 2, 0), (3, 'Tiga', 'k', 1, '3', 432, 2, 1), (4, 'Empat', 'k', 1, '4', 432, 2, 0)`); err != nil {
			return err
		}
		for id := int64(1); id <= 4; id++ {
			if err := db.BooksFTS.Insert(ctx, tx, id); err != nil {
				return err
			}
		}
		return db.DeleteBook(ctx, tx, deleted)
	})
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if a.user != (auth.User{}) {
				r = r.WithContext(auth.WithUser(r.Context(), a.user))
			}
			next.ServeHTTP(w, r)
		})
	})
	register(r, handlers{&app.Deps{DB: a.db, Logger: slog.New(slog.NewTextHandler(&a.log, nil))}, func() time.Time { return a.now }})
	a.h = r
	t.Cleanup(func() { dbtest.CheckFTS(t, a.db) })
	return a
}

func (a *api) write(fn func(context.Context, *sql.Tx) error) {
	a.Helper()
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error { return fn(ctx, tx) }); err != nil {
		a.Fatal(err)
	}
}

func (a *api) exec(query string) {
	a.Helper()
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, query)
		return err
	})
}

func (a *api) post(body string) *httptest.ResponseRecorder { return a.do("POST", "/reading", body) }

func (a *api) do(method, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

// reading is a request body; pages can be several numbers or be made by pageList.
func reading(book int, day, pages string) string {
	return fmt.Sprintf(`{"book_id":%d,"day":%q,"pages":[%s]}`, book, day, pages)
}

func pageList(first, last int) string {
	var list []string
	for page := first; page <= last; page++ {
		list = append(list, fmt.Sprint(page))
	}
	return strings.Join(list, ",")
}

func (a *api) want(status int, body, field string) {
	a.Helper()
	rec := a.post(body)
	if len(body) > 100 {
		body = body[:100] + "…"
	}
	if rec.Code != status || !strings.Contains(rec.Body.String(), field) || status == 204 && rec.Body.Len() > 0 {
		a.Errorf("%s: %d %s, want %d %s", body, rec.Code, rec.Body, status, field)
	}
}

// stored returns the rows of all users: "user day book pages count".
func (a *api) stored() string {
	a.Helper()
	var s string
	if err := a.db.Read().QueryRowContext(context.Background(), `SELECT coalesce(group_concat(concat_ws(' ', user_id, day, book_id, pages, page_count), '; '), '')
		FROM (SELECT * FROM reading_days ORDER BY user_id, day, book_id)`).Scan(&s); err != nil {
		a.Fatal(err)
	}
	return s
}

func (a *api) wantStored(want string) {
	a.Helper()
	if got := a.stored(); got != want {
		a.Errorf("stored %q, want %q", got, want)
	}
}

func TestRecord(t *testing.T) {
	a := newAPI(t)
	a.want(204, reading(open, today, "84,82,83,82"), "")
	a.wantStored("1 2026-12-26 1 82-84 3")
	a.want(204, reading(open, today, "97,85"), "")
	a.want(204, reading(open, "2026-12-25", "82"), "") // the same page on another day
	a.want(204, reading(short, today, "10"), "")
	a.user.ID = 2
	a.want(204, reading(open, today, "82"), "")
	a.wantStored("1 2026-12-25 1 82 1; 1 2026-12-26 1 82-85,97 5; 1 2026-12-26 2 10 1; 2 2026-12-26 1 82 1")
}

// Sent again, overlapping from two devices, and in any order: always the same set.
func TestAnyOrder(t *testing.T) {
	sent := []string{
		reading(open, today, pageList(10, 20)), reading(open, today, pageList(15, 25)), reading(open, "2026-12-20", "7"),
		reading(deleted, today, "3,1"),
	}
	a := newAPI(t)
	orders := 0
	var send func(done, left []string)
	send = func(done, left []string) {
		if len(left) > 0 {
			for i := range left {
				send(append(slices.Clone(done), left[i]), slices.Delete(slices.Clone(left), i, i+1))
			}
			return
		}
		a.exec("DELETE FROM reading_days")
		for _, body := range slices.Concat(done, done[:2]) {
			a.want(204, body, "")
			a.want(204, body, "")
		}
		a.wantStored("1 2026-12-20 1 7 1; 1 2026-12-26 1 10-25 16; 1 2026-12-26 4 1,3 2")
		orders++
	}
	send(nil, sent)
	if orders != 24 {
		t.Errorf("%d orders", orders)
	}
}

func TestParallel(t *testing.T) {
	a := newAPI(t)
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() {
			// 50 requests of two pages each, which overlap with those of the neighbours,
			// and with it the same request from everybody.
			for _, body := range []string{reading(open, today, fmt.Sprintf("%d,%d", i+1, i+2)), reading(short, today, "1,2,3")} {
				if rec := a.post(body); rec.Code != 204 {
					t.Errorf("%d %s", rec.Code, rec.Body)
				}
			}
		})
	}
	wg.Wait()
	a.wantStored("1 2026-12-26 1 1-51 51; 1 2026-12-26 2 1-3 3")
}

// Requests at the same time cannot get past the limit together.
func TestParallelLimit(t *testing.T) {
	a := newAPI(t)
	var wg sync.WaitGroup
	var mu sync.Mutex
	status := map[int]int{}
	for i := range 50 {
		wg.Go(func() {
			rec := a.post(reading(1000+i, today, pageList(1, 100)))
			mu.Lock()
			defer mu.Unlock()
			status[rec.Code]++
		})
	}
	wg.Wait()
	var pages int
	if err := a.db.Read().QueryRowContext(t.Context(), "SELECT sum(page_count) FROM reading_days").Scan(&pages); err != nil || pages != 2000 || status[204] != 20 || status[422] != 30 {
		t.Errorf("%d pages, %v, answers %v", pages, err, status)
	}
}

func TestDayLimit(t *testing.T) {
	a := newAPI(t)
	for i := range 3 {
		a.want(204, reading(noBook, today, pageList(500*i+1, 500*i+500)), "")
	}
	a.want(204, reading(open, today, pageList(1, 400)), "")
	a.want(204, reading(noBook, today, pageList(1501, 1599)), "") // 1,999
	before := a.stored()
	const full = `"fields":{"pages":"paling banyak 2.000 halaman per hari"}`
	a.want(422, reading(open, today, "401,402"), full) // nothing of it is kept
	a.want(422, reading(short, today, "1,2"), full)
	a.wantStored(before)
	a.want(204, reading(open, today, "400,401"), "") // one of them is new: 2,000
	a.want(422, reading(open, today, "402"), full)
	a.want(422, reading(short, today, "1"), full)
	a.want(204, reading(open, today, pageList(1, 401)), "") // again, although the day is full
	a.want(204, reading(open, "2026-12-25", "402"), "")
	a.user.ID = 2
	a.want(204, reading(open, today, "402"), "")
}

func TestDays(t *testing.T) {
	a := newAPI(t)
	const allowed = `"fields":{"day":"harus antara 2026-09-27 dan 2026-12-27"}`
	for day, status := range map[string]int{"2026-09-26": 422, "2026-09-27": 204, "2026-12-27": 204, "2026-12-28": 422, "0000-01-01": 422, "9999-12-31": 422} {
		a.want(status, reading(open, day, "1"), map[int]string{422: allowed}[status])
	}
	// At UTC+14 the next day starts at 10:00.
	a.now = a.now.Add(-time.Second)
	a.want(422, reading(open, "2026-12-27", "2"), `"harus antara 2026-09-27 dan 2026-12-26"`)
	// The clock of the server may have any zone.
	a.now = time.Date(2026, 12, 27, 5, 0, 0, 0, time.FixedZone("", 7*3600)) // 22:00 UTC on the 26th
	a.want(422, reading(open, "2026-12-28", "2"), allowed)
}

func TestInvalid(t *testing.T) {
	a := newAPI(t)
	for body, fields := range map[string]string{
		`{}`: `{"book_id":"wajib diisi","day":"wajib diisi","pages":"wajib diisi"}`,
		`{"book_id":0,"day":"26-12-2026","pages":[]}`:            `{"book_id":"harus minimal 1","day":"harus berupa tanggal, mis. 2026-12-26","pages":"harus berisi 1 sampai 500 halaman"}`,
		reading(open, "2026-02-30", "1"):                         `{"day":"harus berupa`,
		reading(open, "2026-12-2", "1"):                          `{"day":"harus berupa`,
		reading(open, "2026-12-26T00:00:00Z", "1"):               `{"day":"harus berupa`,
		reading(open, " 2026-12-26", "1"):                        `{"day":"harus berupa`,
		reading(open, today, "0"):                                `{"pages":"harus antara 1 dan 100000"}`,
		reading(open, today, "1,null"):                           `{"pages":"harus antara 1 dan 100000"}`,
		reading(noBook, today, "1,100001"):                       `{"pages":"harus antara 1 dan 100000"}`,
		reading(open, today, "1.5"):                              `{"pages":"tipe data salah"}`,
		reading(open, today, `"1"`):                              `{"pages":"tipe data salah"}`,
		reading(open, today, pageList(1, 501)):                   `{"pages":"harus berisi 1 sampai 500 halaman"}`,
		reading(open, today, "1,433"):                            `{"pages":"harus antara 1 dan 432"}`,
		reading(short, today, "11"):                              `{"pages":"harus antara 1 dan 10"}`,
		`{"book_id":1,"day":"2026-12-26","pages":null}`:          `{"pages":"tidak boleh null"}`,
		`{"book_id":"1","day":"2026-12-26","pages":[1]}`:         `{"book_id":"tipe data salah"}`,
		`{"book_id":1,"day":"2026-12-26","pages":[1],"time":60}`: `{"time":"field tidak dikenal"}`,
	} {
		a.want(422, body, `"code":"validation_failed","message":"Beberapa field tidak valid.","details":{"fields":`+fields)
	}
	a.want(400, `{"book_id":1,`, `"bad_request"`)
	// The longest valid request fits, even with spaces.
	a.want(413, strings.Repeat(" ", 8<<10)+reading(open, today, "1"), `"payload_too_large"`)
	a.wantStored("")
	a.want(204, reading(noBook, today, strings.ReplaceAll(pageList(99501, 100000), ",", ", ")), "")
	a.want(204, reading(open, today, "432"), "")

	r := httptest.NewRequest("POST", "/reading", strings.NewReader(reading(open, today, "1")))
	r.Header.Set("Content-Type", "text/plain")
	rec := httptest.NewRecorder()
	if a.h.ServeHTTP(rec, r); rec.Code != 415 {
		t.Errorf("text/plain: %d", rec.Code)
	}
	a.exec("UPDATE books SET page_count = 0 WHERE id = 2")
	a.want(422, reading(short, today, "1"), `{"pages":"buku ini tidak memiliki halaman"}`)
}

// Whether a book was deleted, is private or never existed makes no difference in
// any answer, nor in what is kept.
func TestUnseenBooks(t *testing.T) {
	answers := map[int]string{}
	for _, book := range []int{hidden, deleted, noBook} {
		a := newAPI(t)
		var b strings.Builder
		for _, body := range []string{
			reading(book, today, "1,2"), reading(book, today, "1,2"), reading(book, today, "433"), reading(book, today, "100000"), // beyond the real 432
			reading(book, today, "100001"), reading(book, today, "0"), reading(book, "2026-12-28", "1"), reading(book, "x", "433"),
			reading(book, today, pageList(1001, 1500)), reading(book, today, pageList(1501, 2000)), reading(book, today, pageList(2001, 2500)),
			reading(book, today, pageList(2501, 3000)), reading(book, today, "433"),
		} {
			rec := a.post(body)
			fmt.Fprintf(&b, "%d %v %s\n", rec.Code, rec.Header(), rec.Body)
		}
		b.WriteString(strings.ReplaceAll(a.stored(), fmt.Sprintf("%s %d ", today, book), "book "))
		answers[book] = b.String()
	}
	if answers[hidden] != answers[noBook] || answers[deleted] != answers[noBook] {
		t.Errorf("private:\n%s\ndeleted:\n%s\nnever there:\n%s", answers[hidden], answers[deleted], answers[noBook])
	}
	if got := answers[noBook]; !strings.HasPrefix(got, "204 ") || strings.Contains(got, "404 ") || strings.Contains(got, "432") || !strings.Contains(got, "2.000") {
		t.Error(got)
	}

	// Whoever sees the book is told its length.
	for _, id := range []int64{2, 3} {
		a := newAPI(t)
		a.user = auth.User{ID: id, Role: auth.RoleContributor}
		a.want(422, reading(hidden, today, "433"), `"harus antara 1 dan 432"`)
	}
}

// What was read stays when the book goes, and comes back with it.
func TestBookGoes(t *testing.T) {
	a := newAPI(t)
	a.want(204, reading(open, today, "1,2"), "")
	a.want(204, reading(short, today, "1"), "")
	a.exec("UPDATE books SET is_private = 1 WHERE id = 1")
	a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteBook(ctx, tx, short) })
	a.wantStored("1 2026-12-26 1 1-2 2; 1 2026-12-26 2 1 1")
	a.want(204, reading(open, today, "3"), "") // read offline before that
	a.want(204, reading(short, today, "2"), "")
	a.wantStored("1 2026-12-26 1 1-3 3; 1 2026-12-26 2 1-2 2")
}

// reading_days and book_reads rely on this: the id of a deleted book, also of the
// newest one, never belongs to another book.
func TestBookIDsAreNotUsedAgain(t *testing.T) {
	a := newAPI(t)
	add := func() (id int64) {
		a.write(func(ctx context.Context, tx *sql.Tx) error {
			err := tx.QueryRowContext(ctx, `INSERT INTO books (title, storage_key, file_size_bytes, file_sha256, page_count) VALUES ('Baru', 'k', 1, 'x', 9) RETURNING id`).Scan(&id)
			if err != nil {
				return err
			}
			return db.BooksFTS.Insert(ctx, tx, id)
		})
		return id
	}
	remove := func(id int64) {
		a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteBook(ctx, tx, id) })
	}
	first := add()
	if first != deleted+1 {
		t.Errorf("id %d after the deleted book %d", first, deleted)
	}
	for _, id := range []int64{open, short, hidden, first} {
		remove(id)
	}
	if id := add(); id != first+1 { // now that the table is empty
		t.Errorf("id %d, want %d", id, first+1)
	}
}

func TestUserDeleted(t *testing.T) {
	a := newAPI(t)
	a.want(204, reading(open, today, "1"), "")
	a.exec(`INSERT INTO book_reads (user_id, book_id) VALUES (1, 1), (2, 1); INSERT INTO badges VALUES (1, 'first_book', '2026-12-26'), (2, 'first_book', '2026-12-26')`)
	a.user.ID = 2
	a.want(204, reading(open, today, "1"), "")
	a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteUser(ctx, tx, 1) })
	for _, table := range []string{"reading_days", "book_reads", "badges"} {
		var gone, kept int
		if err := a.db.Read().QueryRowContext(t.Context(), "SELECT count(*) FILTER (WHERE user_id = 1), count(*) FILTER (WHERE user_id = 2) FROM "+table).Scan(&gone, &kept); err != nil || gone != 0 || kept != 1 {
			t.Errorf("%s: %d rows of the deleted user, %d of the other, %v", table, gone, kept, err)
		}
	}
	// A request that was authenticated just before.
	a.user.ID = 1
	a.want(401, reading(open, today, "1"), `"unauthorized"`)
	a.want(401, reading(noBook, today, "1"), `"unauthorized"`)
	a.user = auth.User{}
	a.want(401, reading(open, today, "1"), `"unauthorized"`)
}

// Known pages and refused ones are answered while somebody else writes.
func TestNothingNewDoesNotWait(t *testing.T) {
	a := newAPI(t)
	a.want(204, reading(open, today, "1,2,3"), "")
	a.write(func(context.Context, *sql.Tx) error { // holds the write lock
		for body, want := range map[string]int{reading(open, today, "2"): 204, reading(open, today, "433"): 422} {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			r := httptest.NewRequestWithContext(ctx, "POST", "/reading", strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			if a.h.ServeHTTP(rec, r); rec.Code != want {
				t.Errorf("%s: %d %s", body, rec.Code, rec.Body)
			}
		}
		return nil
	})
}

func TestDatabaseErrors(t *testing.T) {
	a := newAPI(t)
	a.exec("INSERT INTO reading_days VALUES (1, '2026-12-26', 1, '9-1', 1)")
	a.want(500, reading(open, today, "1"), `"internal_error"`)
	if !strings.Contains(a.log.String(), "invalid pages") {
		t.Errorf("log: %s", a.log.String())
	}
	a.wantStored("1 2026-12-26 1 9-1 1")
	a.exec("DROP TABLE reading_days")
	a.want(500, reading(open, today, "1"), `"internal_error"`)
}
