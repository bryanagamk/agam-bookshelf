package server_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
)

// activity is a library in which user 4, a reader, has something of everything,
// also public and private. The users 1 to 3 have one of the roles each. The admin
// has other progress, a shelf and a highlight in the same book.
type activity struct {
	*testing.T
	db  *db.DB
	h   http.Handler
	log bytes.Buffer
}

func newActivity(t *testing.T) *activity {
	t.Helper()
	a := &activity{T: t, db: dbtest.NewFile(t)}
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO users (id, email, display_name, password_hash, role) VALUES (1, 'a@x.id', 'Admin', '', 'admin'),
				(2, 'k@x.id', 'Kontributor', '', 'contributor'), (3, 'p@x.id', 'Pembaca', '', 'reader'), (4, 'b@x.id', 'Budi', '', 'reader');
			INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count)
				VALUES (1, 'Buku Satu', 'k', 1, printf('%064d', 1), 100), (2, 'Buku Dua', 'k', 1, printf('%064d', 2), 100), (3, 'Buku Tiga', 'k', 1, printf('%064d', 3), 100);
			INSERT INTO reading_progress (user_id, book_id, page, percentage, status, client_updated_at, updated_at) VALUES
				(1, 1, 90, 90, 'reading', '2026-12-20 10:00:00', '2026-12-20 10:00:00'),
				(4, 1, 12, 12, 'reading', '2026-12-01 10:00:00', '2026-12-01 10:00:00'),
				(4, 2, 100, 100, 'finished', '2026-12-02 10:00:00', '2026-12-02 10:00:00');
			INSERT INTO shelves (id, user_id, name, is_public) VALUES (1, 4, 'rahasia-rak', 0), (2, 4, 'Umum', 1), (3, 1, 'Milik admin', 0);
			INSERT INTO shelf_books VALUES (1, 1), (1, 3), (3, 2);
			INSERT INTO bookmarks (id, user_id, book_id, page, label, created_at) VALUES (1, 4, 1, 5, 'rahasia-tanda', '2026-12-01 10:00:00');
			INSERT INTO highlights (id, user_id, book_id, page, quote, rects, is_public, created_at) VALUES
				(1, 4, 1, 6, 'rahasia-kutipan', '[[0,0,1,1]]', 0, '2026-12-01 10:00:00'), (2, 4, 1, 7, 'umum', '[[0,0,1,1]]', 1, '2026-12-01 10:00:00'),
				(3, 1, 1, 8, 'milik admin', '[[0,0,1,1]]', 0, '2026-12-01 10:00:00');
			INSERT INTO notes (id, user_id, book_id, highlight_id, page, body, created_at) VALUES
				(1, 4, 1, 1, 6, 'rahasia-komentar', '2026-12-01 10:00:00'), (2, 4, 1, NULL, 9, 'rahasia-catatan', '2026-12-01 10:00:00')`); err != nil {
			return err
		}
		for id := int64(1); id <= 3; id++ {
			if err := db.BooksFTS.Insert(ctx, tx, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	roles := map[string]auth.User{"admin": {ID: 1, Role: auth.RoleAdmin}, "contributor": {ID: 2, Role: auth.RoleContributor}, "reader": {ID: 3, Role: auth.RoleReader}, "budi": {ID: 4, Role: auth.RoleReader}}
	a.h = server.New(fstest.MapFS{"index.html": {}}, &app.Deps{
		Config: &config.Config{AppBaseURL: "http://localhost"}, DB: a.db, Logger: server.NewLogger(&a.log),
		Authenticate: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if u, ok := roles[r.Header.Get("Test-User")]; ok {
					r = r.WithContext(auth.WithUser(r.Context(), u))
				}
				next.ServeHTTP(w, r)
			})
		},
	})
	return a
}

func (a *activity) get(as, path string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "/api"+path, nil)
	r.Header.Set("Test-User", as)
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

// want compares the whole answer for the admin.
func (a *activity) want(path string, want string) {
	a.Helper()
	rec := a.get("admin", path)
	var got, expected any
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		a.Fatal(err)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK || !reflect.DeepEqual(got, expected) {
		a.Errorf("%s:\n got %d %s\nwant %s", path, rec.Code, rec.Body, want)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		a.Errorf("%s: Cache-Control %q", path, got)
	}
}

// dump returns all rows of all tables, also of the full-text indexes.
func (a *activity) dump() string {
	a.Helper()
	ctx := context.Background()
	read := func(query string) (list []string) {
		rows, err := a.db.Read().QueryContext(ctx, query)
		if err != nil {
			a.Fatal(err)
		}
		defer func() { _ = rows.Close() }()
		columns, err := rows.Columns()
		if err != nil {
			a.Fatal(err)
		}
		for rows.Next() {
			values := make([]any, len(columns))
			for i := range values {
				values[i] = new(any)
			}
			if err := rows.Scan(values...); err != nil {
				a.Fatal(err)
			}
			line := ""
			for _, v := range values {
				line += fmt.Sprintf("%v|", *v.(*any))
			}
			list = append(list, strings.TrimSuffix(line, "|"))
		}
		if err := rows.Err(); err != nil {
			a.Fatal(err)
		}
		return list
	}
	var b strings.Builder
	for _, table := range read("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name") {
		fmt.Fprintf(&b, "%s: %q\n", table, read(`SELECT * FROM "`+table+`"`))
	}
	return b.String()
}

var activityPaths = []string{
	"/users/4/reading", "/users/4/shelves", "/users/4/shelves/1/books", "/users/4/annotations/books", "/users/4/books/1/annotations",
}

// Every role on every operation, and none of it changes anything or is logged.
func TestUserActivityAccess(t *testing.T) {
	a := newActivity(t)
	before := a.dump()
	if !strings.Contains(before, "rahasia-komentar") || !strings.Contains(before, "2026-12-01") {
		t.Fatalf("the dump misses rows: %s", before)
	}
	for _, path := range activityPaths {
		for as, status := range map[string]int{"admin": 200, "contributor": 403, "reader": 403, "budi": 403, "": 401} {
			rec := a.get(as, path)
			if rec.Code != status || status != 200 && strings.Contains(rec.Body.String(), "rahasia") {
				t.Errorf("%s as %q: %d %s, want %d", path, as, rec.Code, rec.Body, status)
			}
		}
		for old, missing := range map[string]string{"/users/4": "/users/99", "/users/4/": "/users/x/"} {
			path := strings.Replace(path, old, missing, 1)
			if rec := a.get("admin", path); rec.Code != 404 || !strings.Contains(rec.Body.String(), `"not_found"`) {
				t.Errorf("%s: %d %s, want 404", path, rec.Code, rec.Body)
			}
		}
		for _, method := range []string{"POST", "PUT", "PATCH", "DELETE"} {
			r := httptest.NewRequest(method, "/api"+path, nil)
			r.Header.Set("Test-User", "admin")
			rec := httptest.NewRecorder()
			if a.h.ServeHTTP(rec, r); rec.Code != 405 && rec.Code != 404 {
				t.Errorf("%s %s: %d", method, path, rec.Code)
			}
		}
	}
	for _, path := range []string{
		"/users/4/shelves/3/books", // of the admin
		"/users/4/shelves/99/books", "/users/4/shelves/x/books", "/users/4/books/99/annotations", "/users/4/books/x/annotations",
	} {
		if rec := a.get("admin", path); rec.Code != 404 {
			t.Errorf("%s: %d %s, want 404", path, rec.Code, rec.Body)
		}
	}
	if after := a.dump(); after != before {
		t.Errorf("the database changed from\n%s\nto\n%s", before, after)
	}
	if log := a.log.String(); strings.Contains(log, "rahasia") || !strings.Contains(log, "/api/users/4/reading") {
		t.Errorf("log: %s", log)
	}
}

func TestUserActivityContent(t *testing.T) {
	a := newActivity(t)
	const (
		one = `"book":{"id":1,"title":"Buku Satu","cover_url":null,"page_count":100}`
		// Page 12, not page 90 of the admin.
		reading = `{` + one + `,"progress":{"book_id":1,"page":12,"percentage":12,"status":"reading","client_updated_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-01T10:00:00Z"}}`
		two     = `{"book":{"id":2,"title":"Buku Dua","cover_url":null,"page_count":100},"progress":{"book_id":2,"page":100,"percentage":100,"status":"finished","client_updated_at":"2026-12-02T10:00:00Z","updated_at":"2026-12-02T10:00:00Z"}}`
		three   = `{"book":{"id":3,"title":"Buku Tiga","cover_url":null,"page_count":100},"progress":null}`
		owner   = `"owner":{"id":4,"display_name":"Budi"},"is_owner":false`
	)
	a.want("/users/4/reading", `{"items":[`+two+`,`+reading+`],"next_cursor":null}`)
	a.want("/users/3/reading", `{"items":[],"next_cursor":null}`)
	a.want("/users/4/shelves", `{"items":[{"id":1,"name":"rahasia-rak","is_public":false,`+owner+`,"book_count":2},{"id":2,"name":"Umum","is_public":true,`+owner+`,"book_count":0}]}`)
	a.want("/users/3/shelves", `{"items":[]}`)
	a.want("/users/1/shelves", `{"items":[{"id":3,"name":"Milik admin","is_public":false,"owner":{"id":1,"display_name":"Admin"},"is_owner":true,"book_count":1}]}`)
	a.want("/users/4/shelves/1/books", `{"items":[`+three+`,`+reading+`],"next_cursor":null}`)
	a.want("/users/4/shelves/2/books", `{"items":[],"next_cursor":null}`)
	a.want("/users/4/annotations/books", `{"items":[{`+one+`,"counts":{"bookmarks":1,"highlights":2,"notes":2}}]}`)
	a.want("/users/3/annotations/books", `{"items":[]}`)
	a.want("/users/4/books/2/annotations", `{"book_id":2,"bookmarks":[],"highlights":[],"page_notes":[]}`)

	body := a.get("admin", "/users/4/books/1/annotations").Body.String()
	for _, text := range []string{"rahasia-tanda", "rahasia-kutipan", "rahasia-komentar", "rahasia-catatan", "umum"} {
		if !strings.Contains(body, text) {
			t.Errorf("%s is missing in %s", text, body)
		}
	}
	if strings.Contains(body, "milik admin") {
		t.Errorf("annotations of the admin in %s", body)
	}
}

// Admins get nothing new from the operations that everybody uses.
func TestAdminsSeeNothingPrivateElsewhere(t *testing.T) {
	a := newActivity(t)
	for _, path := range []string{"/shelves/1", "/shelves/1/books", "/highlights/1", "/highlights/2", "/notes/1", "/notes/2", "/bookmarks/1"} {
		if rec := a.get("admin", path); rec.Code != 404 {
			t.Errorf("%s: %d %s, want 404", path, rec.Code, rec.Body)
		}
		if rec := a.get("budi", path); rec.Code != 200 {
			t.Errorf("%s of its owner: %d %s", path, rec.Code, rec.Body)
		}
	}
	for _, path := range []string{"/shelves", "/annotations", "/annotations?q=rahasia", "/annotations/books", "/books/1/annotations", "/books/1/annotations/public", "/books/1/annotations/export", "/books/1/progress"} {
		rec := a.get("admin", path)
		if rec.Code != 200 || strings.Contains(rec.Body.String(), "rahasia") || strings.Contains(rec.Body.String(), `"page":12,`) {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
}

func TestUserActivityPages(t *testing.T) {
	a := newActivity(t)
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error {
		// Most books share one time, so that the id has to decide.
		for id := int64(10); id < 60; id++ {
			if _, err := tx.ExecContext(ctx, `INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count) VALUES (?1, 'B' || ?1, 'k', 1, 'x' || ?1, 10)`, id); err != nil {
				return err
			}
			if err := db.BooksFTS.Insert(ctx, tx, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO reading_progress (user_id, book_id, client_updated_at, updated_at)
				VALUES (4, ?, '2026-11-01 00:00:00', '2026-11-01 00:00:00')`, id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO shelf_books VALUES (2, ?)", id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for path, total := range map[string]int{"/users/4/reading": 52, "/users/4/shelves/2/books": 50} {
		seen, cursor, first := map[int64]bool{}, "", ""
		for {
			rec := a.get("admin", path+"?limit=20&cursor="+cursor)
			var page struct {
				Items []struct {
					Book struct{ ID int64 }
				}
				NextCursor *string `json:"next_cursor"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil || rec.Code != 200 {
				t.Fatalf("%s: %d %s", path, rec.Code, rec.Body)
			}
			for _, item := range page.Items {
				if seen[item.Book.ID] {
					t.Errorf("%s: book %d twice", path, item.Book.ID)
				}
				seen[item.Book.ID] = true
			}
			if page.NextCursor == nil {
				break
			}
			cursor = *page.NextCursor
			if first == "" {
				first = cursor
			}
		}
		if len(seen) != total {
			t.Errorf("%s: %d books, want %d", path, len(seen), total)
		}
		for query, status := range map[string]int{"cursor=!": 400, "limit=x": 400, "limit=0": 422, "limit=101": 422} {
			if rec := a.get("admin", path+"?"+query); rec.Code != status {
				t.Errorf("%s?%s: %d, want %d", path, query, rec.Code, status)
			}
		}
		// A cursor belongs to one user and one list.
		for _, other := range []string{"/users/1/reading", "/users/1/shelves/3/books", "/users/4/shelves/1/books"} {
			if rec := a.get("admin", other+"?cursor="+first); rec.Code != 400 {
				t.Errorf("cursor of %s for %s: %d", path, other, rec.Code)
			}
		}
	}
}

func TestUserActivityDatabaseError(t *testing.T) {
	a := newActivity(t)
	a.h = server.New(fstest.MapFS{"index.html": {}}, &app.Deps{DB: a.db, Logger: slog.New(slog.DiscardHandler), Authenticate: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), auth.User{ID: 1, Role: auth.RoleAdmin})))
		})
	}})
	if err := a.db.Close(); err != nil {
		t.Fatal(err)
	}
	for _, path := range activityPaths {
		if rec := a.get("admin", path); rec.Code != 500 || !strings.Contains(rec.Body.String(), "internal_error") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
}
