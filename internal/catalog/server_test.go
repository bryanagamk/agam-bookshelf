package catalog_test

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
)

func TestRoutesAreServed(t *testing.T) {
	h := server.New(fstest.MapFS{"index.html": {}}, &app.Deps{
		DB:     dbtest.New(t),
		Logger: slog.New(slog.DiscardHandler),
		Authenticate: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), auth.User{ID: 1, Role: auth.RoleReader})))
			})
		},
	})
	for _, path := range []string{"/api/books", "/api/books/continue-reading", "/api/authors", "/api/tags", "/api/series", "/api/series/continue", "/api/publishers", "/api/languages"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Errorf("%s: status %d: %s", path, rec.Code, rec.Body)
		}
	}
}
