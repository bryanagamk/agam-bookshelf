package server_test

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/user"
)

// The routes of other packages are behind the real login, not only those of
// package user.
func TestCatalogNeedsSession(t *testing.T) {
	log := slog.New(slog.DiscardHandler)
	cfg := &config.Config{AdminEmail: "a@example.com", AdminPassword: "rahasia-123"}
	database := dbtest.New(t)
	service := auth.New(database, "secret", log)
	if err := user.Bootstrap(context.Background(), database, service, cfg, log); err != nil {
		t.Fatal(err)
	}
	h := server.New(fstest.MapFS{"index.html": {}}, &app.Deps{
		Config: cfg, Logger: log, DB: database, Auth: service, Authenticate: service.Authenticate,
	})
	do := func(r *http.Request) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}

	login := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"email":"a@example.com","password":"rahasia-123"}`))
	login.Header.Set("Content-Type", "application/json")
	rec := do(login)
	cookies := rec.Result().Cookies()
	if rec.Code != http.StatusOK || len(cookies) != 1 {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	forged := &http.Cookie{Name: cookies[0].Name, Value: "x" + cookies[0].Value}
	for _, tt := range []struct {
		name   string
		cookie *http.Cookie
		want   int
	}{{"no session", nil, 401}, {"forged session", forged, 401}, {"session", cookies[0], 200}} {
		r := httptest.NewRequest(http.MethodGet, "/api/books", nil)
		if tt.cookie != nil {
			r.AddCookie(tt.cookie)
		}
		if rec := do(r); rec.Code != tt.want {
			t.Errorf("%s: %d %s, want %d", tt.name, rec.Code, rec.Body, tt.want)
		}
	}
}
