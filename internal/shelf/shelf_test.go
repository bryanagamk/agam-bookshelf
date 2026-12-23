package shelf_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
)

// The users of the test database.
const (
	nobody = 0
	budi   = 1
	siti   = 2
	admin  = 3
)

// api is the whole server with books 1 to 5 and no shelves.
type api struct {
	*testing.T
	db *db.DB
	h  http.Handler
}

func newAPI(t *testing.T) *api {
	t.Helper()
	a := &api{T: t, db: dbtest.NewFile(t)}
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO users (email, display_name, password_hash, role) VALUES
			('budi@example.com', 'Budi', '', 'reader'), ('siti@example.com', 'Siti Rahma', '', 'reader'), ('admin@example.com', 'admin', '', 'admin')`); err != nil {
			return err
		}
		for i := int64(1); i <= 5; i++ {
			if _, err := tx.ExecContext(ctx, `INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count)
				VALUES (?1, 'Buku ' || ?1, 'k', 1, ?1, 9)`, i); err != nil {
				return err
			}
			if err := db.BooksFTS.Insert(ctx, tx, i); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	a.h = server.New(fstest.MapFS{"index.html": {}}, &app.Deps{DB: a.db, Logger: slog.New(slog.DiscardHandler), Authenticate: authenticate})
	t.Cleanup(func() { dbtest.CheckFTS(t, a.db) })
	return a
}

// authenticate stands for a session that was valid when it was checked: the user
// comes from the header and need not exist.
func authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := auth.User{Role: auth.RoleReader}
		if _, err := fmt.Sscan(r.Header.Get("Test-User"), &u.ID); err == nil && u.ID != nobody {
			if u.ID == admin {
				u.Role = auth.RoleAdmin
			}
			r = r.WithContext(auth.WithUser(r.Context(), u))
		}
		next.ServeHTTP(w, r)
	})
}

// do sends a request such as "PATCH /shelves/1".
func (a *api) do(user int, request, body string) *httptest.ResponseRecorder {
	method, path, _ := strings.Cut(request, " ")
	r := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
	r.Header.Set("Test-User", fmt.Sprint(user))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

func (a *api) want(rec *httptest.ResponseRecorder, status int, want string) {
	a.Helper()
	var got, expected any
	if want == "" {
		if rec.Code != status || rec.Body.Len() != 0 {
			a.Errorf("got %d %s, want %d without a body", rec.Code, rec.Body, status)
		}
		return
	}
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		a.Fatal(err)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != status || !reflect.DeepEqual(got, expected) {
		a.Errorf("got %d %s, want %d %s", rec.Code, rec.Body, status, want)
	}
}

// create makes a shelf and returns its path.
func (a *api) create(user int, name string, public bool) string {
	a.Helper()
	rec := a.do(user, "POST /shelves", fmt.Sprintf(`{"name":%q,"is_public":%v}`, name, public))
	if rec.Code != 201 {
		a.Fatalf("create %q: %d %s", name, rec.Code, rec.Body)
	}
	return strings.TrimPrefix(rec.Header().Get("Location"), "/api")
}

func (a *api) exec(query string, args ...any) {
	a.Helper()
	if err := a.db.Write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(query, args...)
		return err
	}); err != nil {
		a.Fatal(err)
	}
}

func (a *api) deleteWith(remove func(context.Context, *sql.Tx, int64) error, id int64) {
	a.Helper()
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error { return remove(ctx, tx, id) }); err != nil {
		a.Fatal(err)
	}
}

// bookIDs returns the ids of a page of books.
func (a *api) bookIDs(rec *httptest.ResponseRecorder) (ids []int64, next string) {
	a.Helper()
	var page struct {
		Items []struct {
			ID int64 `json:"id"`
		} `json:"items"`
		NextCursor string `json:"next_cursor"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil || rec.Code != 200 {
		a.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	ids = []int64{}
	for _, b := range page.Items {
		ids = append(ids, b.ID)
	}
	return ids, page.NextCursor
}

const (
	notFound     = `{"error":{"code":"not_found","message":"Data tidak ditemukan."}}`
	forbidden    = `{"error":{"code":"forbidden","message":"Anda tidak memiliki akses untuk tindakan ini."}}`
	unauthorized = `{"error":{"code":"unauthorized","message":"Silakan login terlebih dahulu."}}`
	duplicate    = `{"error":{"code":"duplicate","message":"Anda sudah punya rak dengan nama ini.","details":{"field":"name"}}}`
)

func shelfJSON(id int, name string, public bool, owner int, ownerName string, isOwner bool, books int) string {
	return fmt.Sprintf(`{"id":%d,"name":%q,"is_public":%v,"owner":{"id":%d,"display_name":%q},"is_owner":%v,"book_count":%d}`,
		id, name, public, owner, ownerName, isOwner, books)
}

func TestLifecycle(t *testing.T) {
	a := newAPI(t)
	rec := a.do(budi, "POST /shelves", `{"name":"  Bacaan liburan\n"}`)
	a.want(rec, 201, shelfJSON(1, "Bacaan liburan", false, budi, "Budi", true, 0))
	if got := rec.Header().Get("Location"); got != "/api/shelves/1" {
		t.Errorf("Location %q", got)
	}
	a.want(a.do(budi, "PATCH /shelves/1", `{"name":"Favorit"}`), 200, shelfJSON(1, "Favorit", false, budi, "Budi", true, 0))
	a.want(a.do(budi, "PATCH /shelves/1", `{"is_public":true}`), 200, shelfJSON(1, "Favorit", true, budi, "Budi", true, 0))
	a.want(a.do(budi, "PATCH /shelves/1", `{"name":"Favorit","is_public":false}`), 200, shelfJSON(1, "Favorit", false, budi, "Budi", true, 0))

	a.want(a.do(budi, "POST /shelves/1/books/2", ""), 204, "")
	a.want(a.do(budi, "POST /shelves/1/books/4", ""), 204, "")
	rec = a.do(budi, "GET /shelves/1", "")
	a.want(rec, 200, shelfJSON(1, "Favorit", false, budi, "Budi", true, 2))
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("the shelf may be cached")
	}

	a.want(a.do(budi, "DELETE /shelves/1", ""), 204, "")
	a.want(a.do(budi, "GET /shelves/1", ""), 404, notFound)
	a.want(a.do(budi, "DELETE /shelves/1", ""), 404, notFound)
	if ids, _ := a.bookIDs(a.do(budi, "GET /books", "")); len(ids) != 5 {
		t.Errorf("deleting the shelf left books %v", ids)
	}
}

func TestList(t *testing.T) {
	a := newAPI(t)
	a.want(a.do(budi, "GET /shelves", ""), 200, `{"items":[]}`)
	a.exec("INSERT INTO users (id, email, display_name, password_hash) VALUES (4, 'b2@example.com', 'Budi', '')")
	a.create(siti, "Sastra", true)        // 1
	a.create(siti, "Rahasia", false)      // 2
	a.create(budi, "untuk dibaca", false) // 3
	a.create(budi, "Favorit", true)       // 4
	a.create(4, "Zoologi", true)          // 5
	a.create(4, "arsip", true)            // 6
	a.create(admin, "Rekomendasi", true)  // 7
	a.do(siti, "POST /shelves/1/books/1", "")
	items := func(shelves ...string) string { return `{"items":[` + strings.Join(shelves, ",") + `]}` }
	sastra := shelfJSON(1, "Sastra", true, siti, "Siti Rahma", false, 1)
	arsip, zoologi := shelfJSON(6, "arsip", true, 4, "Budi", false, 0), shelfJSON(5, "Zoologi", true, 4, "Budi", false, 0)
	a.want(a.do(budi, "GET /shelves", ""), 200, items(
		shelfJSON(4, "Favorit", true, budi, "Budi", true, 0), shelfJSON(3, "untuk dibaca", false, budi, "Budi", true, 0),
		shelfJSON(7, "Rekomendasi", true, admin, "admin", false, 0), arsip, zoologi, sastra))
	// An admin does not see private shelves either. Two owners with the same
	// name are not mixed.
	a.want(a.do(admin, "GET /shelves", ""), 200, items(
		shelfJSON(7, "Rekomendasi", true, admin, "admin", true, 0),
		shelfJSON(4, "Favorit", true, budi, "Budi", false, 0), arsip, zoologi, sastra))
}

// Every request for a shelf of somebody else.
func TestAccess(t *testing.T) {
	a := newAPI(t)
	private, public := a.create(siti, "Rahasia", false), a.create(siti, "Sastra", true)
	for _, shelf := range []string{private, public} {
		a.want(a.do(siti, "POST "+shelf+"/books/1", ""), 204, "")
	}
	before := a.do(siti, "GET /shelves", "").Body.String()
	for _, user := range []int{budi, admin} {
		for _, tt := range []struct{ method, sub, body string }{
			{"GET", "", ""},
			{"GET", "/books", ""},
			{"PATCH", "", `{"name":"x"}`},
			{"PATCH", "", `{"is_public":true}`},
			{"DELETE", "", ""},
			{"POST", "/books/2", ""},
			{"POST", "/books/99", ""},
			{"DELETE", "/books/1", ""},
		} {
			// The same answer as for a shelf that does not exist.
			hidden, missing := a.do(user, tt.method+" "+private+tt.sub, tt.body), a.do(user, tt.method+" /shelves/99"+tt.sub, tt.body)
			a.want(hidden, 404, notFound)
			a.want(missing, 404, notFound)
			hidden.Header().Del("X-Request-Id")
			missing.Header().Del("X-Request-Id")
			if !reflect.DeepEqual(hidden.Header(), missing.Header()) {
				t.Errorf("%s %s: private %v, missing %v", tt.method, tt.sub, hidden.Header(), missing.Header())
			}
			rec := a.do(user, tt.method+" "+public+tt.sub, tt.body)
			if tt.method == "GET" {
				if rec.Code != 200 {
					t.Errorf("GET %s of a public shelf: %d %s", tt.sub, rec.Code, rec.Body)
				}
				continue
			}
			a.want(rec, 403, forbidden)
		}
	}
	if after := a.do(siti, "GET /shelves", "").Body.String(); after != before {
		t.Errorf("changed from %s to %s", before, after)
	}
	// Private again: invisible at once.
	a.do(siti, "PATCH "+public, `{"is_public":false}`)
	a.want(a.do(budi, "GET "+public+"/books", ""), 404, notFound)
	a.want(a.do(budi, "DELETE "+public, ""), 404, notFound)
}

func TestNameIsUniquePerUser(t *testing.T) {
	a := newAPI(t)
	a.create(budi, "Favorit", false)
	other := a.create(budi, "Lain", false)
	a.want(a.do(budi, "POST /shelves", `{"name":" Favorit "}`), 409, duplicate)
	a.want(a.do(budi, "PATCH "+other, `{"name":"Favorit","is_public":true}`), 409, duplicate)
	a.want(a.do(budi, "GET "+other, ""), 200, shelfJSON(2, "Lain", false, budi, "Budi", true, 0))
	a.create(budi, "favorit", false) // case-sensitive
	a.create(budi, "Caf\u00e9", false)
	a.want(a.do(budi, "POST /shelves", `{"name":"Cafe\u0301"}`), 409, duplicate) // the same name in NFD
	a.create(budi, "👨\u200d👩\u200d👧", false)
	a.create(siti, "Favorit", false)
}

func TestInvalidRequests(t *testing.T) {
	a := newAPI(t)
	shelf := a.create(budi, "Favorit", false)
	for _, tt := range []struct {
		body           string
		create, update int
	}{
		{`{}`, 422, 422},
		{`{"name":""}`, 422, 422},
		{`{"name":" \t\n "}`, 422, 422},
		{`{"name":"` + strings.Repeat("é", 101) + `"}`, 422, 422},
		{`{"name":"a\nb"}`, 422, 422},
		{`{"name":"a\u0000b"}`, 422, 422},
		{`{"name":"\u200b\u2060"}`, 422, 422}, // invisible
		{`{"name":"\u200d \u0301"}`, 422, 422},
		{`{"name":null}`, 422, 422},
		{`{"name":1}`, 422, 422},
		{`{"name":"x","is_public":null}`, 422, 422},
		{`{"name":"x","is_public":"true"}`, 422, 422},
		{`{"name":"x","owner":2}`, 422, 422},
		{`[]`, 400, 400},
		{`{"is_public":true}`, 422, 200},
		{`{"name":" ` + strings.Repeat("é", 100) + ` "}`, 201, 409},
	} {
		if rec := a.do(budi, "POST /shelves", tt.body); rec.Code != tt.create {
			t.Errorf("create %s: %d %s, want %d", tt.body, rec.Code, rec.Body, tt.create)
		}
		if rec := a.do(budi, "PATCH "+shelf, tt.body); rec.Code != tt.update {
			t.Errorf("update %s: %d %s, want %d", tt.body, rec.Code, rec.Body, tt.update)
		}
	}
	for _, id := range []string{"0", "-1", "x", "1x", "99999999999999999999"} {
		a.want(a.do(budi, "GET /shelves/"+id, ""), 404, notFound)
		a.want(a.do(budi, "GET /shelves/"+id+"/books", ""), 404, notFound)
		a.want(a.do(budi, "POST "+shelf+"/books/"+id, ""), 404, notFound)
	}
	if rec := a.do(budi, "GET "+shelf+"/books?limit=0", ""); rec.Code != 422 {
		t.Errorf("limit=0: %d %s", rec.Code, rec.Body)
	}
}

func TestBooks(t *testing.T) {
	a := newAPI(t)
	shelf, other := a.create(budi, "Favorit", true), a.create(budi, "Lain", false)
	for _, id := range []int{4, 1, 5, 2} {
		for range 2 { // twice is the same as once
			a.want(a.do(budi, fmt.Sprintf("POST %s/books/%d", shelf, id), ""), 204, "")
		}
	}
	a.do(budi, "POST "+other+"/books/3", "")
	a.want(a.do(budi, "POST "+shelf+"/books/99", ""), 404, notFound)

	// All books have the same created_at, so only the id decides. The second
	// page does not depend on changes of the first one.
	rec := a.do(siti, "GET "+shelf+"/books?limit=2", "")
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control %q", got)
	}
	first, next := a.bookIDs(rec)
	a.want(a.do(budi, "DELETE "+shelf+"/books/5", ""), 204, "")
	second, end := a.bookIDs(a.do(siti, "GET "+shelf+"/books?limit=2&cursor="+next, ""))
	if !reflect.DeepEqual(append(first, second...), []int64{5, 4, 2, 1}) || end != "" {
		t.Errorf("pages %v %v, then %q", first, second, end)
	}
	// A cursor of one shelf is refused for another.
	if rec := a.do(budi, "GET "+other+"/books?limit=2&cursor="+next, ""); rec.Code != 400 {
		t.Errorf("cursor of another shelf: %d %s", rec.Code, rec.Body)
	}
	if ids, _ := a.bookIDs(a.do(budi, "GET "+shelf+"/books?q=buku&sort=title", "")); !reflect.DeepEqual(ids, []int64{1, 2, 4}) {
		t.Errorf("search on the shelf by title: %v", ids)
	}

	// Removing is idempotent, also for a book that was deleted meanwhile.
	a.deleteWith(db.DeleteBook, 4)
	for _, id := range []int{5, 4, 99} {
		a.want(a.do(budi, fmt.Sprintf("DELETE %s/books/%d", shelf, id), ""), 204, "")
	}
	a.want(a.do(budi, "GET "+shelf, ""), 200, shelfJSON(1, "Favorit", true, budi, "Budi", true, 2))
}

// The user, the shelf or the book disappears while others change the shelf: each
// answer is one of those in the contract.
func TestDeletedMeanwhile(t *testing.T) {
	a := newAPI(t)
	var wg sync.WaitGroup
	for i := range 20 {
		shelf := a.create(budi, fmt.Sprint("Rak ", i), false)
		a.exec("INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count) VALUES (?1, '', 'k', 1, ?1, 9)", 100+i)
		a.exec("INSERT INTO books_fts (rowid, title, description, authors_text, tags_text, series) SELECT id, title, description, authors_text, tags_text, series FROM books WHERE id = ?", 100+i)
		book := fmt.Sprintf("%s/books/%d", shelf, 100+i)
		for range 3 {
			wg.Go(func() {
				if rec := a.do(budi, "POST "+book, ""); rec.Code != 204 && rec.Code != 404 {
					t.Errorf("add: %d %s", rec.Code, rec.Body)
				}
			})
		}
		wg.Go(func() {
			if i%2 == 0 {
				a.want(a.do(budi, "DELETE "+shelf, ""), 204, "")
				return
			}
			ctx := context.Background()
			if err := a.db.Write(ctx, func(tx *sql.Tx) error { return db.DeleteBook(ctx, tx, int64(100+i)) }); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	var left int
	if err := a.db.Read().QueryRowContext(context.Background(), "SELECT count(*) FROM shelf_books").Scan(&left); err != nil || left != 0 {
		t.Errorf("%d books left on shelves, %v", left, err)
	}
}

func TestUnauthenticated(t *testing.T) {
	a := newAPI(t)
	shelf := a.create(budi, "Favorit", false)
	public := a.create(siti, "Sastra", true)
	requests := []struct{ request, body string }{
		{"GET /shelves", ""},
		{"POST /shelves", `{"name":"x"}`},
		{"GET " + shelf, ""},
		{"PATCH " + shelf, `{"name":"x"}`},
		{"DELETE " + shelf, ""},
		{"GET " + shelf + "/books", ""},
		{"GET " + public + "/books", ""},
		{"PATCH " + public, `{"name":"x"}`},
		{"POST " + shelf + "/books/1", ""},
		{"DELETE " + shelf + "/books/1", ""},
	}
	for _, r := range requests {
		a.want(a.do(nobody, r.request, r.body), 401, unauthorized)
	}
	// Deleted between the check of the session and the query.
	a.deleteWith(db.DeleteUser, budi)
	for _, r := range requests {
		a.want(a.do(budi, r.request, r.body), 401, unauthorized)
	}
	a.want(a.do(siti, "GET /shelves", ""), 200, `{"items":[`+shelfJSON(2, "Sastra", true, siti, "Siti Rahma", true, 0)+`]}`)
}

// With a real session cookie instead of the Test-User header.
func TestRealSession(t *testing.T) {
	a := newAPI(t)
	log := slog.New(slog.DiscardHandler)
	service := auth.New(a.db, "secret", log)
	ctx := context.Background()
	hash, err := service.HashPassword(ctx, "rahasia-budi-123")
	if err != nil {
		t.Fatal(err)
	}
	a.exec("UPDATE users SET password_hash = ? WHERE id = 1", hash)
	_, cookie, err := service.Login(ctx, auth.ClientIP(httptest.NewRequest("GET", "/", nil)), "budi@example.com", "rahasia-budi-123")
	if err != nil {
		t.Fatal(err)
	}
	h := server.New(fstest.MapFS{"index.html": {}}, &app.Deps{DB: a.db, Logger: log, Auth: service, Authenticate: service.Authenticate})
	create := func(name string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/shelves", strings.NewReader(`{"name":"`+name+`"}`))
		r.Header.Set("Content-Type", "application/json")
		r.AddCookie(cookie)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	a.want(create("Favorit"), 201, shelfJSON(1, "Favorit", false, budi, "Budi", true, 0))
	a.deleteWith(db.DeleteUser, budi)
	a.want(create("Lagi"), 401, unauthorized)
}

func TestDatabaseError(t *testing.T) {
	a := newAPI(t)
	a.create(budi, "Favorit", false)
	a.exec("ALTER TABLE shelf_books RENAME TO gone")
	for _, r := range []string{"GET /shelves", "GET /shelves/1", "GET /shelves/1/books", "DELETE /shelves/1", "POST /shelves/1/books/1"} {
		a.want(a.do(budi, r, ""), 500, `{"error":{"code":"internal_error","message":"Terjadi kesalahan pada server."}}`)
	}
	a.exec("ALTER TABLE gone RENAME TO shelf_books")
}

func TestDeletingABookUsesTheIndex(t *testing.T) {
	a := newAPI(t)
	var id, parent, unused int
	var plan string
	err := a.db.Read().QueryRowContext(context.Background(), "EXPLAIN QUERY PLAN DELETE FROM shelf_books WHERE book_id = 1").
		Scan(&id, &parent, &unused, &plan)
	if err != nil || !strings.Contains(plan, "idx_shelf_books_book") {
		t.Errorf("plan %q, %v", plan, err)
	}
}
