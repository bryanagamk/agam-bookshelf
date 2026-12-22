package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

func testSPA() fstest.MapFS {
	return fstest.MapFS{
		"index.html":       {Data: []byte("<!doctype html><title>spa</title>")},
		"favicon.svg":      {Data: []byte("<svg/>")},
		"assets/app-1a.js": {Data: []byte("console.log(1)")},
	}
}

func do(t *testing.T, h http.Handler, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
	return rec
}

func TestAPIUnknownRouteReturnsJSON404(t *testing.T) {
	h := New(testSPA(), nil)
	for _, target := range []string{"/api", "/api/", "/api/x", "/api/books/42/unknown"} {
		rec := do(t, h, http.MethodGet, target)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s: status = %d, want 404", target, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
			t.Fatalf("%s: content-type = %q, want application/json", target, ct)
		}
		var body httpx.ErrorBody
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s: invalid JSON %q: %v", target, rec.Body.String(), err)
		}
		if body.Error.Code != "not_found" || body.Error.Message == "" {
			t.Fatalf("%s: unexpected body %+v", target, body)
		}
	}
}

func TestSPAFallbackAndStaticFiles(t *testing.T) {
	h := New(testSPA(), nil)
	tests := []struct {
		target   string
		status   int
		contains string
	}{
		{"/", http.StatusOK, "<title>spa</title>"},
		{"/index.html", http.StatusOK, "<title>spa</title>"},
		{"/books/42", http.StatusOK, "<title>spa</title>"},
		{"/admin/users?page=2", http.StatusOK, "<title>spa</title>"},
		{"/assets", http.StatusOK, "<title>spa</title>"},
		{"/favicon.svg", http.StatusOK, "<svg/>"},
		{"/assets/app-1a.js", http.StatusOK, "console.log(1)"},
		{"/assets/missing.js", http.StatusNotFound, ""},
		{"/../../etc/passwd", http.StatusOK, "<title>spa</title>"}, // cleaned, never escapes fsys
		{"/../embed.go", http.StatusOK, "<title>spa</title>"},      // unknown ext -> SPA route
		{"/admin/users/a@b.com", http.StatusOK, "<title>spa</title>"},
		{"/books/v1.2", http.StatusOK, "<title>spa</title>"},
		{"/assets/no-ext-missing", http.StatusNotFound, ""},
		{"/logo.PNG", http.StatusNotFound, ""},
		{"/pdf.worker.min.mjs", http.StatusNotFound, ""},
	}
	for _, tt := range tests {
		rec := do(t, h, http.MethodGet, tt.target)
		if rec.Code != tt.status {
			t.Errorf("%s: status = %d, want %d", tt.target, rec.Code, tt.status)
			continue
		}
		if !strings.Contains(rec.Body.String(), tt.contains) {
			t.Errorf("%s: body %q does not contain %q", tt.target, rec.Body.String(), tt.contains)
		}
	}

	if cc := do(t, h, http.MethodGet, "/assets/app-1a.js").Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Errorf("hashed asset Cache-Control = %q, want immutable", cc)
	}
	if cc := do(t, h, http.MethodGet, "/books/1").Header().Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("index Cache-Control = %q, want no-cache", cc)
	}
	if rec := do(t, h, http.MethodPost, "/books/1"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST to SPA: status = %d, want 405", rec.Code)
	}
}

// TestRegisterPattern demonstrates the feature-package convention from
// routes.go: a package registers RELATIVE paths on the router mounted at /api.
func TestRegisterPattern(t *testing.T) {
	register := func(r chi.Router, _ *app.Deps) { // stands in for e.g. book.Register
		r.Get("/ping", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
		})
	}

	r := chi.NewRouter()
	r.Route("/api", func(api chi.Router) {
		register(api, &app.Deps{})
		api.NotFound(apiNotFound)
		api.MethodNotAllowed(apiMethodNotAllowed)
	})

	if rec := do(t, r, http.MethodGet, "/api/ping"); rec.Code != http.StatusOK || rec.Body.String() != `{"ok":true}` {
		t.Fatalf("GET /api/ping = %d %q", rec.Code, rec.Body.String())
	}
	rec := do(t, r, http.MethodDelete, "/api/ping")
	if rec.Code != http.StatusMethodNotAllowed || !strings.Contains(rec.Body.String(), "method_not_allowed") {
		t.Fatalf("DELETE /api/ping = %d %q", rec.Code, rec.Body.String())
	}
}
