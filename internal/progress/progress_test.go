package progress

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

const origin = "https://book.example.com"

// api serves the routes to user 1, at 10:00:30 server time. Book 1 has 432 pages.
type api struct {
	*testing.T
	db   *db.DB
	h    http.Handler
	user auth.User // the zero value is not logged in
	now  time.Time
}

func newAPI(t *testing.T) *api {
	t.Helper()
	a := &api{T: t, db: dbtest.NewFile(t), user: auth.User{ID: 1, Role: auth.RoleReader}, now: time.Date(2026, 12, 22, 10, 0, 30, 5e8, time.UTC)}
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO users (email, password_hash) VALUES ('a@example.com', ''), ('b@example.com', '');
			INSERT INTO books (title, storage_key, file_size_bytes, file_sha256, page_count) VALUES ('Clean Architecture', 'k', 1, 's', 432)`); err != nil {
			return err
		}
		return db.BooksFTS.Insert(ctx, tx, 1)
	})
	d := &app.Deps{DB: a.db, Config: &config.Config{AppBaseURL: origin}, Logger: slog.New(slog.DiscardHandler)}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if a.user != (auth.User{}) {
				r = r.WithContext(auth.WithUser(r.Context(), a.user))
			}
			next.ServeHTTP(w, r)
		})
	})
	register(r, handlers{d, func() time.Time { return a.now }})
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

func (a *api) do(method, book, body string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "/books/"+book+"/progress", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	for i := 0; i < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

// want compares the response with JSON, given as `"page":1,...` without book_id.
func (a *api) want(rec *httptest.ResponseRecorder, fields string) {
	a.Helper()
	var got, want any
	if err := json.Unmarshal([]byte(`{"book_id":1,`+fields+`}`), &want); err != nil {
		a.Fatal(err)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != 200 || !reflect.DeepEqual(got, want) {
		a.Errorf("got %d %s, want 200 %s", rec.Code, rec.Body, fields)
	}
}

// at is the JSON of a position at 10:00:<second>.
func at(second, page int, percentage float64) string {
	return fmt.Sprintf(`{"page":%d,"percentage":%v,"client_updated_at":"2026-12-22T10:00:%02dZ"}`, page, percentage, second)
}

func TestGetAndPut(t *testing.T) {
	a := newAPI(t)
	const never = `"page":1,"percentage":0,"status":"unread","client_updated_at":null,"updated_at":null`
	a.want(a.do("GET", "1", ""), never)

	const stored = `"page":121,"percentage":28.01,"status":"reading","client_updated_at":"2026-12-22T10:00:00Z","updated_at":"2026-12-22T10:00:30Z"`
	a.want(a.do("PUT", "1", at(0, 121, 28.01)), stored+`,"applied":true`)
	rec := a.do("GET", "1", "")
	a.want(rec, stored)
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("progress may be cached")
	}

	a.user.ID = 2
	a.want(a.do("GET", "1", ""), never) // of its own
}

// Two devices write to the same book; the older position arrives last.
func TestLastWriteWins(t *testing.T) {
	a := newAPI(t)
	const phone = `"page":140,"percentage":32.41,"status":"reading","client_updated_at":"2026-12-22T10:00:20Z","updated_at":"2026-12-22T10:00:30Z"`
	a.want(a.do("PUT", "1", at(20, 140, 32.41)), phone+`,"applied":true`)
	a.now = a.now.Add(time.Hour)
	for _, stale := range []string{
		at(10, 100, 23),
		at(20, 100, 23), // the same second: not strictly newer
		`{"status":"finished","client_updated_at":"2026-12-22T10:00:19Z"}`,
		`{"page":100,"percentage":23,"client_updated_at":"2026-12-22T10:00:20.999Z"}`,  // fractions do not count
		`{"page":100,"percentage":23,"client_updated_at":"2026-12-22T17:00:19+07:00"}`, // 10:00:19Z
	} {
		a.want(a.do("PUT", "1", stale), phone+`,"applied":false`)
		if rec := a.do("POST", "1", stale); rec.Code != 204 {
			t.Errorf("stale beacon: %d", rec.Code)
		}
	}
	a.want(a.do("GET", "1", ""), phone)

	// The same position later is stored, so that writes in between stay stale.
	a.want(a.do("PUT", "1", at(40, 140, 32.41)), `"page":140,"percentage":32.41,"status":"reading",
		"client_updated_at":"2026-12-22T10:00:40Z","updated_at":"2026-12-22T11:00:30Z","applied":true`)
	if rec := a.do("PUT", "1", at(30, 100, 23)); !strings.Contains(rec.Body.String(), `"applied":false`) {
		t.Errorf("write in between: %s", rec.Body)
	}
}

func TestParallelDevices(t *testing.T) {
	a := newAPI(t)
	var wg sync.WaitGroup
	var applied atomic.Int32
	for i := range 60 {
		wg.Go(func() {
			// Seconds 0 to 29, each from two devices with different pages.
			rec := a.do("PUT", "1", at(i/2, 100+i, 20))
			if rec.Code != 200 {
				t.Errorf("%d %s", rec.Code, rec.Body)
			}
			if i/2 == 29 && strings.Contains(rec.Body.String(), `"applied":true`) {
				applied.Add(1)
			}
		})
	}
	wg.Wait()
	if body := a.do("GET", "1", "").Body.String(); !strings.Contains(body, "10:00:29Z") || applied.Load() != 1 {
		t.Errorf("newest time applied %d times, stored %s", applied.Load(), body)
	}
}

// A device with a wrong clock must not keep the others from saving.
func TestClockAhead(t *testing.T) {
	a := newAPI(t)
	put := func(ts string, page int) string {
		return a.do("PUT", "1", fmt.Sprintf(`{"page":%d,"percentage":5,"client_updated_at":%q}`, page, ts)).Body.String()
	}
	if got := put("2031-01-01T00:00:00Z", 10); !strings.Contains(got, `"client_updated_at":"2026-12-22T10:00:30Z"`) || !strings.Contains(got, `"applied":true`) {
		t.Errorf("clock years ahead: %s, want the server time", got)
	}
	a.now = a.now.Add(5 * time.Second)
	if got := put("2026-12-22T10:00:35Z", 20); !strings.Contains(got, `"applied":true`) {
		t.Errorf("a correct device afterwards: %s", got)
	}
	a.now = a.now.Add(5 * time.Second)
	if got := put("2031-01-01T00:00:10Z", 30); !strings.Contains(got, `"page":30`) || !strings.Contains(got, `"applied":true`) {
		t.Errorf("the wrong device again: %s", got)
	}
}

// Up to one minute ahead is a normal difference and kept.
func TestClockAheadLimit(t *testing.T) {
	for sent, want := range map[string]string{ // the server has 10:00:30
		"2026-12-22T10:01:30Z": "2026-12-22T10:01:30Z",
		"2026-12-22T10:01:31Z": "2026-12-22T10:00:30Z",
	} {
		a := newAPI(t)
		rec := a.do("PUT", "1", fmt.Sprintf(`{"page":1,"percentage":5,"client_updated_at":%q}`, sent))
		if !strings.Contains(rec.Body.String(), `"client_updated_at":"`+want+`"`) {
			t.Errorf("sent %s: %s, want %s", sent, rec.Body, want)
		}
	}
}

func TestUserDeletedMeanwhile(t *testing.T) {
	a := newAPI(t)
	a.user.ID = 3 // authenticated, but not in the database
	for _, method := range []string{"PUT", "POST"} {
		if rec := a.do(method, "1", at(0, 1, 1)); rec.Code != 401 || !strings.Contains(rec.Body.String(), `"unauthorized"`) {
			t.Errorf("%s: %d %s, want 401", method, rec.Code, rec.Body)
		}
	}
}

func TestBookWithoutPages(t *testing.T) {
	a := newAPI(t)
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE books SET page_count = 0")
		return err
	})
	if rec := a.do("PUT", "1", at(0, 1, 1)); rec.Code != 422 || !strings.Contains(rec.Body.String(), `"page":"buku ini tidak memiliki halaman"`) {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

func TestStatus(t *testing.T) {
	type step struct {
		body, status string
		page         int
	}
	pos := func(percentage float64) string { return fmt.Sprintf(`"page":7,"percentage":%v`, percentage) }
	for name, steps := range map[string][]step{
		"derived": {
			{pos(0), "unread", 7}, {pos(0.1), "reading", 7}, {pos(98.99), "reading", 7}, {pos(0), "unread", 7},
			{pos(99), "finished", 7}, {pos(3), "finished", 7}, {pos(0), "finished", 7},
		},
		"manual, never opened":          {{`"status":"finished"`, "finished", 1}},
		"manual keeps the position":     {{pos(50), "reading", 7}, {`"status":"unread"`, "unread", 7}, {pos(51), "reading", 7}},
		"manual undoes finished":        {{pos(100), "finished", 7}, {`"status":"reading"`, "reading", 7}, {pos(50), "reading", 7}},
		"manual together with position": {{pos(100) + `,"status":"reading"`, "reading", 7}, {pos(100), "finished", 7}},
	} {
		t.Run(name, func(t *testing.T) {
			a := newAPI(t)
			for i, s := range steps {
				rec := a.do("PUT", "1", fmt.Sprintf(`{%s,"client_updated_at":"2026-12-22T10:00:%02dZ"}`, s.body, i))
				var got Progress
				if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != 200 || string(got.Status) != s.status || got.Page != int64(s.page) {
					t.Fatalf("step %d, %s: %d %s, want %s on page %d", i, s.body, rec.Code, rec.Body, s.status, s.page)
				}
			}
		})
	}
}

func TestInvalid(t *testing.T) {
	a := newAPI(t)
	const ts = `,"client_updated_at":"2026-12-22T10:00:00Z"}`
	for body, field := range map[string]string{
		at(0, 433, 100):                                        `"page":"harus antara 1 dan 432"`,
		at(0, 0, 0):                                            `"page"`,
		at(0, 1, 100.01):                                       `"percentage"`,
		at(0, 1, -0.01):                                        `"percentage"`,
		`{"page":1` + ts:                                       `"percentage"`,
		`{"percentage":1` + ts:                                 `"page"`,
		`{"page":1,"status":"reading"` + ts:                    `"percentage"`,
		`{"page":1.5,"percentage":1` + ts:                      `"page"`,
		`{"status":"done"` + ts:                                `"status"`,
		`{"status":"reading","page":null` + ts:                 `"page"`,
		`{"status":"reading","x":1` + ts:                       `"x"`,
		`{"client_updated_at":"2026-12-22T10:00:00Z"}`:         `"page"`,
		`{"status":"reading"}`:                                 `"client_updated_at"`,
		`{"status":"reading","client_updated_at":"yesterday"}`: `"client_updated_at"`,
		`{"status":"reading","client_updated_at":"0001-01-01T00:00:00Z"}`: `"client_updated_at"`,
	} {
		for _, method := range []string{"PUT", "POST"} {
			rec := a.do(method, "1", body)
			if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"validation_failed"`) || !strings.Contains(rec.Body.String(), field) {
				t.Errorf("%s %s: %d %s, want 422 %s", method, body, rec.Code, rec.Body, field)
			}
		}
	}
	if rec := a.do("PUT", "1", at(0, 432, 100)); rec.Code != 200 {
		t.Errorf("last page: %d %s", rec.Code, rec.Body)
	}
}

func TestBookNotFoundAndLogin(t *testing.T) {
	a := newAPI(t)
	for _, method := range []string{"GET", "PUT", "POST"} {
		for _, id := range []string{"2", "0", "-1", "x", "99999999999999999999"} {
			if rec := a.do(method, id, at(0, 1, 0)); rec.Code != 404 || !strings.Contains(rec.Body.String(), `"not_found"`) {
				t.Errorf("%s book %s: %d %s", method, id, rec.Code, rec.Body)
			}
		}
	}
	a.user = auth.User{}
	for _, method := range []string{"GET", "PUT", "POST"} {
		if rec := a.do(method, "1", at(0, 1, 0)); rec.Code != 401 {
			t.Errorf("%s without login: %d", method, rec.Code)
		}
	}
}

func TestBeacon(t *testing.T) {
	a := newAPI(t)
	const plain = "text/plain;charset=UTF-8" // what browsers send for a string
	for i, tt := range []struct {
		contentType, origin string
		status              int
	}{
		{plain, origin, 204},
		{"application/json", "", 204}, // needs a CORS preflight, so no form or foreign beacon can send it
		{plain, "https://evil.example.com", 403},
		{plain, "null", 403},
		{plain, "", 403},
		{"application/x-www-form-urlencoded", origin, 415},
	} {
		rec := a.do("POST", "1", at(i, i+1, 1), "Content-Type", tt.contentType, "Origin", tt.origin)
		saved := strings.Contains(a.do("GET", "1", "").Body.String(), fmt.Sprintf(`"page":%d,`, i+1))
		if rec.Code != tt.status || saved != (tt.status == 204) || (tt.status == 403) != strings.Contains(rec.Body.String(), "origin_mismatch") {
			t.Errorf("%s from %q: %d %s, saved %v, want %d", tt.contentType, tt.origin, rec.Code, rec.Body, saved, tt.status)
		}
	}
	if rec := a.do("PUT", "1", at(20, 1, 1), "Content-Type", plain, "Origin", origin); rec.Code != 415 {
		t.Errorf("PUT text/plain: %d, want 415", rec.Code)
	}
}

// Stale, invalid and unknown writes are answered while somebody else writes.
func TestRefusedWritesDoNotWaitForWriters(t *testing.T) {
	a := newAPI(t)
	a.do("PUT", "1", at(20, 10, 5))
	a.write(func(context.Context, *sql.Tx) error { // holds the write lock
		for body, want := range map[string]int{at(10, 9, 4): 200, at(25, 433, 100): 422} {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			r := httptest.NewRequestWithContext(ctx, "PUT", "/books/1/progress", strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			a.h.ServeHTTP(rec, r)
			if rec.Code != want {
				b, _ := io.ReadAll(rec.Body)
				t.Errorf("%s: %d %s, want %d", body, rec.Code, b, want)
			}
		}
		return nil
	})
}

// The book is deleted between the first check and the write.
func TestBookDeletedMeanwhile(t *testing.T) {
	a := newAPI(t)
	started, done := make(chan struct{}), make(chan *httptest.ResponseRecorder, 1)
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		go func() {
			close(started)
			done <- a.do("PUT", "1", at(0, 1, 1))
		}()
		<-started
		time.Sleep(50 * time.Millisecond) // usually enough to pass the first check
		return db.DeleteBook(ctx, tx, 1)
	})
	if rec := <-done; rec.Code != 404 {
		t.Errorf("%d %s, want 404", rec.Code, rec.Body)
	}
}

func TestDatabaseError(t *testing.T) {
	a := newAPI(t)
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DROP TABLE reading_progress")
		return err
	})
	for _, method := range []string{"GET", "PUT", "POST"} {
		if rec := a.do(method, "1", at(0, 1, 0)); rec.Code != 500 || strings.Contains(rec.Body.String(), "reading_progress") {
			t.Errorf("%s: %d %s", method, rec.Code, rec.Body)
		}
	}
}
