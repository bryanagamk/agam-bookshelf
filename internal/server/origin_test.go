package server_test

import (
	"bytes"
	"context"
	"database/sql"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/user"
)

const (
	appOrigin    = "https://book.example.com"
	markdownPath = "../../testdata/annotations/valid-basic.md"
)

// newOriginApp is the whole server with an admin, book 1 (that of markdownPath)
// and the admin's shelf 1.
func newOriginApp(t *testing.T, logs *bytes.Buffer) (http.Handler, *app.Deps) {
	t.Helper()
	log := slog.New(slog.NewJSONHandler(logs, nil))
	cfg := &config.Config{AdminEmail: "a@example.com", AdminPassword: "rahasia-123", AppBaseURL: appOrigin}
	database := dbtest.New(t)
	service := auth.New(database, "secret", log)
	ctx := context.Background()
	if err := user.Bootstrap(ctx, database, service, cfg, log); err != nil {
		t.Fatal(err)
	}
	markdown, err := os.ReadFile(markdownPath)
	if err != nil {
		t.Fatal(err)
	}
	sha := regexp.MustCompile(`[0-9a-f]{64}`).Find(markdown)
	if err := database.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count)
			VALUES (1, 'Buku', 'k', 1, ?, 432)`, string(sha)); err != nil {
			return err
		}
		if err := db.BooksFTS.Insert(ctx, tx, 1); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO shelves (id, user_id, name) VALUES (1, 1, 'Rak')")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	d := &app.Deps{Config: cfg, Logger: log, DB: database, Auth: service, Authenticate: service.Authenticate}
	return server.New(fstest.MapFS{"index.html": {}}, d), d
}

func TestOriginOfChanges(t *testing.T) {
	var logs bytes.Buffer
	h, _ := newOriginApp(t, &logs)
	markdown, err := os.ReadFile(markdownPath)
	if err != nil {
		t.Fatal(err)
	}
	const login = `{"email":"a@example.com","password":"rahasia-123"}`
	var session *http.Cookie
	do := func(method, path, contentType, body string, header http.Header) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, appOrigin+path, strings.NewReader(body))
		if contentType != "" {
			r.Header.Set("Content-Type", contentType)
		}
		for name, values := range header {
			r.Header[name] = values
		}
		if session != nil {
			r.AddCookie(session)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	rec := do("POST", "/api/auth/login", "application/json", login, nil)
	if rec.Code != 200 || len(rec.Result().Cookies()) != 1 {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	session = rec.Result().Cookies()[0]

	for _, req := range []struct {
		name, method, path, contentType, body string
		status, noOrigin                      int
	}{
		{"login", "POST", "/api/auth/login", "application/json", login, 200, 200},
		{"add shelf book", "POST", "/api/shelves/1/books/1", "", "", 204, 204},
		{"remove shelf book", "DELETE", "/api/shelves/1/books/1", "", "", 204, 204},
		{"import", "POST", "/api/annotations/import", "text/plain", string(markdown), 200, 200},
		{"book edit", "PATCH", "/api/books/1", "application/json", `{"title":"Baru"}`, 200, 200},
		// Any site can send text/plain, so here a missing Origin is refused as well.
		{"progress beacon", "POST", "/api/books/1/progress", "text/plain",
			`{"page":2,"percentage":1,"client_updated_at":"2026-01-01T00:00:00Z"}`, 204, 403},
		{"progress as JSON", "POST", "/api/books/1/progress", "application/json",
			`{"page":2,"percentage":1,"client_updated_at":"2026-01-01T00:00:00Z"}`, 204, 204},
	} {
		for _, tt := range []struct {
			name   string
			header http.Header
			status int
		}{
			{"foreign", http.Header{"Origin": {"https://evil.example"}}, 403},
			{"sibling site", http.Header{"Origin": {"https://other.example.com"}, "Sec-Fetch-Site": {"same-site"}}, 403},
			{"other scheme", http.Header{"Origin": {"http://book.example.com"}}, 403},
			{"other port", http.Header{"Origin": {appOrigin + ":8443"}}, 403},
			{"longer host", http.Header{"Origin": {appOrigin + ".evil.example"}}, 403},
			{"null", http.Header{"Origin": {"null"}}, 403},
			{"empty", http.Header{"Origin": {""}}, 403},
			{"two origins", http.Header{"Origin": {appOrigin, "https://evil.example"}}, 403},
			{"cross-site without origin", http.Header{"Sec-Fetch-Site": {"cross-site"}}, 403},
			{"same-site without origin", http.Header{"Sec-Fetch-Site": {"same-site"}}, 403},
			{"none without origin", http.Header{"Sec-Fetch-Site": {"none"}}, 403},
			{"right origin", http.Header{"Origin": {appOrigin}, "Sec-Fetch-Site": {"same-origin"}}, req.status},
			// `make dev`: the page of Vite uploads to the Go server.
			{"right origin, other host", http.Header{"Origin": {appOrigin}, "Sec-Fetch-Site": {"cross-site"}}, req.status},
			{"neither header", nil, req.noOrigin},
		} {
			rec := do(req.method, req.path, req.contentType, req.body, tt.header)
			refused := strings.Contains(rec.Body.String(), `"code":"origin_mismatch"`)
			if rec.Code != tt.status || refused != (tt.status == 403) || refused && len(rec.Result().Cookies()) > 0 {
				t.Errorf("%s, %s: %d %.200s, want %d", req.name, tt.name, rec.Code, rec.Body, tt.status)
			}
		}
	}
	if !strings.Contains(logs.String(), `"origin":"https://evil.example","allowed":"`+appOrigin+`"`) {
		t.Error("the refused origin is not in the log")
	}
	// Reading is not restricted; the browser keeps the answer from the other site.
	if rec := do("GET", "/api/books", "", "", http.Header{"Origin": {"https://evil.example"}}); rec.Code != 200 {
		t.Errorf("GET: %d %s", rec.Code, rec.Body)
	}
}

// A route added later cannot miss the check, nor can one outside /api.
func TestOriginOfEveryRoute(t *testing.T) {
	h, _ := newOriginApp(t, &bytes.Buffer{})
	paths := [][2]string{{"POST", "/"}, {"POST", "/healthz"}, {"PUT", "/_storage/x"}, {"POST", "/api/unknown"}, {"PROPFIND", "/"}}
	if err := chi.Walk(h.(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions {
			paths = append(paths, [2]string{method, regexp.MustCompile(`\{[^}]*\}`).ReplaceAllString(route, "1")})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if len(paths) < 25 {
		t.Fatalf("only %d routes found", len(paths))
	}
	for _, p := range paths {
		r := httptest.NewRequest(p[0], p[1], nil)
		r.Header.Set("Origin", "https://evil.example")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != 403 || !strings.Contains(rec.Body.String(), "origin_mismatch") {
			t.Errorf("%s %s: %d %s", p[0], p[1], rec.Code, rec.Body)
		}
	}
}

// Without APP_BASE_URL an empty Origin must not count as a match.
func TestOriginWithoutConfig(t *testing.T) {
	h := server.New(fstest.MapFS{"index.html": {}}, &app.Deps{Config: &config.Config{}, Logger: slog.New(slog.DiscardHandler)})
	for _, origin := range []string{"", "http://example.com"} {
		r := httptest.NewRequest("POST", "http://example.com/api/x", nil)
		r.Header["Origin"] = []string{origin}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != 403 {
			t.Errorf("Origin %q: %d", origin, rec.Code)
		}
	}
}
