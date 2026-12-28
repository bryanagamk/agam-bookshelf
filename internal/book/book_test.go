package book

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// env is the API with users 1 (admin), 2 and 3 (readers).
type env struct {
	*testing.T
	h     http.Handler
	db    *db.DB
	store *flakyStorage
	deps  *app.Deps
	log   *bytes.Buffer
}

// flakyStorage fails on demand.
type flakyStorage struct {
	storage.Storage
	putErr, deleteErr error
	afterPut          func()
	beforeCopy        func() error
	beforeOpen        func(ctx context.Context, key string) error
}

func (s *flakyStorage) Delete(ctx context.Context, key string) error {
	if s.deleteErr != nil {
		return s.deleteErr
	}
	return s.Storage.Delete(ctx, key)
}

func newEnv(t *testing.T, client *enrich.Client) *env {
	t.Helper()
	return newEnvWith(t, client, dbtest.New(t))
}

func newEnvWith(t *testing.T, client *enrich.Client, database *db.DB) *env {
	t.Helper()
	local, err := storage.NewLocalFS(storage.LocalFSOptions{Dir: t.TempDir(), BaseURL: "http://localhost/_storage"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = local.Close() })
	e := &env{T: t, db: database, store: &flakyStorage{Storage: local}, log: &bytes.Buffer{}}
	if client == nil {
		client = &enrich.Client{OpenLibraryURL: "http://127.0.0.1:1", CrossrefURL: "http://127.0.0.1:1"} // must not be asked
	}
	r := chi.NewRouter()
	deps := &app.Deps{Config: &config.Config{MaxUploadMB: 1}, DB: e.db, Storage: e.store, Logger: slog.New(slog.NewTextHandler(e.log, nil))}
	e.deps = deps
	register(r, deps, client)
	catalog.Register(r, deps)
	e.h = r
	for id := 1; id <= 3; id++ {
		role := auth.RoleReader
		if id == 1 {
			role = auth.RoleAdmin
		}
		e.exec("INSERT OR IGNORE INTO users (id, email, password_hash, role) VALUES (?, ?, '', ?)", id, fmt.Sprintf("u%d@example.com", id), role)
	}
	t.Cleanup(func() { dbtest.CheckFTS(t, e.db) }) // runs before the database is closed
	return e
}

func (e *env) write(fn func(ctx context.Context, tx *sql.Tx) error) {
	e.Helper()
	if err := e.db.Write(context.Background(), func(tx *sql.Tx) error { return fn(context.Background(), tx) }); err != nil {
		e.Fatal(err)
	}
}

func (e *env) exec(query string, args ...any) {
	e.Helper()
	e.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, query, args...)
		return err
	})
}

// addBook adds a book with files, last edited a while ago.
func (e *env) addBook(title string, cover bool) (id int64, pdfKey, coverKey string) {
	e.Helper()
	put := func(key string) string {
		if err := e.store.Storage.Put(context.Background(), key, strings.NewReader("x"), 1); err != nil {
			e.Fatal(err)
		}
		return key
	}
	pdfKey = put(storage.BookKey(uuid.NewString()))
	if cover {
		coverKey = put(storage.CoverKey(uuid.NewString()))
	}
	e.write(func(ctx context.Context, tx *sql.Tx) error {
		old := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		res, err := tx.ExecContext(ctx, `INSERT INTO books (title, storage_key, file_size_bytes, file_sha256, page_count, cover_key, created_at, updated_at)
			VALUES (?, ?, 9, lower(hex(randomblob(32))), 100, ?, ?, ?)`, title, pdfKey, coverKey, old, old)
		if err != nil {
			return err
		}
		if id, err = res.LastInsertId(); err != nil {
			return err
		}
		return db.BooksFTS.Insert(ctx, tx, id)
	})
	return id, pdfKey, coverKey
}

// annotate gives the book annotations of a user: n highlights with a note, one
// note on a page and one bookmark.
func (e *env) annotate(userID, bookID int64, n int) {
	e.Helper()
	e.write(func(ctx context.Context, tx *sql.Tx) error {
		insert := func(index *db.FTS, query string, args ...any) (int64, error) {
			res, err := tx.ExecContext(ctx, query, args...)
			if err != nil {
				return 0, err
			}
			id, err := res.LastInsertId()
			if err == nil && index != nil {
				err = index.Insert(ctx, tx, id)
			}
			return id, err
		}
		for i := range n {
			hl, err := insert(&db.HighlightsFTS, "INSERT INTO highlights (user_id, book_id, page, quote, rects, is_public) VALUES (?, ?, 1, 'kutipan', '[]', ?)", userID, bookID, i%2)
			if err != nil {
				return err
			}
			if _, err := insert(&db.NotesFTS, "INSERT INTO notes (user_id, book_id, highlight_id, page, body) VALUES (?, ?, ?, 1, 'catatan')", userID, bookID, hl); err != nil {
				return err
			}
		}
		if _, err := insert(&db.NotesFTS, "INSERT INTO notes (user_id, book_id, page, body, is_public) VALUES (?, ?, 2, 'halaman', 1)", userID, bookID); err != nil {
			return err
		}
		_, err := insert(nil, "INSERT INTO bookmarks (user_id, book_id, page) VALUES (?, ?, 3)", userID, bookID)
		return err
	})
}

func (e *env) do(userID int64, method, target, contentType, body string) *httptest.ResponseRecorder {
	e.Helper()
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	return e.serve(userID, r)
}

func (e *env) serve(userID int64, r *http.Request) *httptest.ResponseRecorder {
	e.Helper()
	if userID != 0 {
		var role auth.Role
		err := e.db.Read().QueryRowContext(context.Background(), "SELECT role FROM users WHERE id = ?", userID).Scan(&role)
		if errors.Is(err, sql.ErrNoRows) { // deleted after the request was authenticated
			role, err = auth.RoleAdmin, nil
		}
		if err != nil {
			e.Fatal(err)
		}
		r = r.WithContext(auth.WithUser(r.Context(), auth.User{ID: userID, Role: role}))
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, r)
	return rec
}

func (e *env) patch(id int64, body string) *httptest.ResponseRecorder {
	e.Helper()
	return e.do(1, http.MethodPatch, fmt.Sprintf("/books/%d", id), "application/json", body)
}

func (e *env) get(userID, id int64) Detail {
	e.Helper()
	return decode[Detail](e, e.do(userID, http.MethodGet, fmt.Sprintf("/books/%d", id), "", ""))
}

func (e *env) search(q string) []int64 {
	e.Helper()
	ids := []int64{}
	for _, b := range decode[catalog.Page](e, e.do(1, http.MethodGet, "/books?q="+q, "", "")).Items {
		ids = append(ids, b.ID)
	}
	return ids
}

func (e *env) count(query string, args ...any) (n int) {
	e.Helper()
	if err := e.db.Read().QueryRowContext(context.Background(), query, args...).Scan(&n); err != nil {
		e.Fatal(err)
	}
	return n
}

// objects returns all keys in the storage.
func (e *env) objects() []string {
	e.Helper()
	keys := []string{}
	for _, prefix := range []string{storage.BooksPrefix, storage.CoversPrefix, storage.UploadsPrefix} {
		for info, err := range e.store.List(context.Background(), prefix) {
			if err != nil {
				e.Fatal(err)
			}
			keys = append(keys, info.Key)
		}
	}
	return keys
}

func (e *env) wantObjects(what string, want ...string) {
	e.Helper()
	slices.Sort(want)
	if got := slices.Sorted(slices.Values(e.objects())); !slices.Equal(got, want) {
		e.Errorf("%s: objects %q, want %q", what, got, want)
	}
}

func (e *env) wantError(rec *httptest.ResponseRecorder, status int, code string, fields ...string) {
	e.Helper()
	var body struct {
		Error struct {
			Code, Message string
			Details       struct{ Fields map[string]string }
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		e.Fatalf("status %d: %q: %v", rec.Code, rec.Body, err)
	}
	if rec.Code != status || body.Error.Code != code || body.Error.Message == "" || len(body.Error.Details.Fields) != len(fields) {
		e.Errorf("got %d %s, want %d %s %v", rec.Code, rec.Body, status, code, fields)
	}
	for _, f := range fields {
		if body.Error.Details.Fields[f] == "" {
			e.Errorf("no message for %s: %s", f, rec.Body)
		}
	}
}

func decode[T any](e *env, rec *httptest.ResponseRecorder) (v T) {
	e.Helper()
	if rec.Code != http.StatusOK {
		e.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		e.Fatal(err)
	}
	return v
}

func TestAccess(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, cover := e.addBook("Buku", true)
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, ""}, {http.MethodPatch, ""}, {http.MethodDelete, ""}, {http.MethodGet, "/delete-impact"}, {http.MethodPut, "/cover"}, {http.MethodGet, "/enrich"},
	} {
		target := fmt.Sprintf("/books/%d%s", id, route.path)
		e.wantError(e.do(0, route.method, target, "application/json", "{}"), 401, "unauthorized")
		if route.method != http.MethodGet || route.path != "" {
			e.wantError(e.do(2, route.method, target, "application/json", "{}"), 403, "forbidden")
		}
		for _, missing := range []string{"999", "0", "-1", "x", "99999999999999999999", "1%2f2"} {
			contentType, body := "application/json", `{"title":"x"}`
			if route.path == "/cover" {
				contentType = "image/jpeg"
			}
			e.wantError(e.do(1, route.method, "/books/"+missing+route.path, contentType, body), 404, "not_found")
		}
	}
	e.wantObjects("after refused requests", pdf, cover)
	if e.get(2, id).Title != "Buku" {
		t.Error("a refused request changed the book")
	}
}

func TestDetail(t *testing.T) {
	e := newEnv(t, nil)
	id, _, coverKey := e.addBook("Buku", true)
	other, _, _ := e.addBook("Lain", false)
	e.annotate(2, id, 2)
	e.annotate(3, id, 1)
	e.annotate(2, other, 5)
	e.exec("INSERT INTO reading_progress (user_id, book_id, page, percentage, status, client_updated_at) VALUES (2, ?, 5, 5, 'reading', '2026-01-01 00:00:00')", id)
	e.exec("INSERT INTO shelves (id, user_id, name, is_public) VALUES (1, 2, 'a', 0), (2, 2, 'b', 0), (3, 3, 'c', 1), (4, 2, 'd', 0)")
	e.exec("INSERT INTO shelf_books (shelf_id, book_id) VALUES (2, ?1), (1, ?1), (3, ?1), (4, ?2)", id, other)

	b := e.get(2, id)
	if want := (AnnotationCounts{1, 2, 3}); b.MyAnnotationCounts != want {
		t.Errorf("counts %+v, want %+v", b.MyAnnotationCounts, want)
	}
	if !slices.Equal(b.MyShelfIDs, []int64{1, 2}) || b.Progress == nil || b.Progress.Page != 5 {
		t.Errorf("shelves %v, progress %+v", b.MyShelfIDs, b.Progress)
	}
	if b.CoverURL == nil || *b.CoverURL != *catalog.CoverURL(id, coverKey) || b.FileSizeBytes != 9 || len(b.FileSHA256) != 64 {
		t.Errorf("book %+v", b)
	}
	if b := e.get(1, id); b.Progress != nil || b.MyAnnotationCounts != (AnnotationCounts{}) || len(b.MyShelfIDs) != 0 {
		t.Errorf("user 1 sees data of others: %+v", b)
	}

	// Exactly the fields of the contract, none of them missing.
	fields := decode[map[string]any](e, e.do(1, http.MethodGet, fmt.Sprintf("/books/%d", id), "", ""))
	var names []string
	for name := range fields {
		names = append(names, name)
	}
	slices.Sort(names)
	want := strings.Fields(`authors can_edit cover_url created_at description download_allowed file_sha256 file_size_bytes id is_private isbn language my_annotation_counts my_shelf_ids
		page_count progress published_year publisher series series_index tags title updated_at uploader`)
	if !slices.Equal(names, want) {
		t.Errorf("fields %v, want %v", names, want)
	}
}
