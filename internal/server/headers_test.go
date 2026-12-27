package server

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// directives splits a policy into its directives and their sources.
func directives(t *testing.T, policy string) map[string][]string {
	t.Helper()
	m := map[string][]string{}
	for part := range strings.SplitSeq(policy, ";") {
		fields := strings.Fields(part)
		if len(fields) == 0 || m[fields[0]] != nil {
			t.Fatalf("empty or repeated directive in %q", policy)
		}
		m[fields[0]] = fields[1:]
	}
	return m
}

func TestSecurityHeadersOnEveryResponse(t *testing.T) {
	cfg := &config.Config{AppBaseURL: "https://book.example.com", R2: config.R2{Endpoint: "https://acc.r2.cloudflarestorage.com"}}
	h := newRouter(testSPA(), &app.Deps{Config: cfg, Logger: slog.New(slog.DiscardHandler)}, func(api chi.Router, _ *app.Deps) {
		api.Get("/panic", func(http.ResponseWriter, *http.Request) { panic("boom") })
		api.Get("/redirect", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://acc.r2.cloudflarestorage.com/b/k", http.StatusFound)
		})
	})
	etag := do(t, h, "GET", "/assets/app-1a.js").Header().Get("ETag")
	want := map[string]string{
		"Content-Security-Policy":    contentSecurityPolicy(cfg.R2.Endpoint),
		"X-Frame-Options":            "DENY",
		"X-Content-Type-Options":     "nosniff",
		"Referrer-Policy":            "strict-origin-when-cross-origin",
		"Cross-Origin-Opener-Policy": "same-origin",
		"Strict-Transport-Security":  "max-age=31536000",
	}
	for _, tt := range []struct {
		name, method, target string
		header               http.Header
		status               int
	}{
		{"page", "GET", "/", nil, 200},
		{"client-side route", "GET", "/books/1", nil, 200},
		{"asset", "GET", "/assets/app-1a.js", nil, 200},
		{"asset not modified", "GET", "/assets/app-1a.js", http.Header{"If-None-Match": {etag}}, 304},
		{"asset not found", "GET", "/assets/x.js", nil, 404},
		{"page, wrong method", "POST", "/", nil, 405},
		{"health", "GET", "/healthz", nil, 503},
		{"API not found", "GET", "/api/x", nil, 404},
		{"API, wrong method", "POST", "/api/panic", nil, 405},
		{"API redirect", "GET", "/api/redirect", nil, 302},
		{"foreign origin", "POST", "/api/x", http.Header{"Origin": {"https://evil.example"}}, 403},
		{"panic", "GET", "/api/panic", nil, 500},
	} {
		r := httptest.NewRequest(tt.method, tt.target, nil)
		for name, values := range tt.header {
			r.Header[name] = values
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != tt.status {
			t.Errorf("%s: status %d, want %d", tt.name, rec.Code, tt.status)
		}
		for name, value := range want {
			if got := rec.Header().Values(name); len(got) != 1 || got[0] != value {
				t.Errorf("%s: %s = %q, want %q", tt.name, name, got, value)
			}
		}
		if got := rec.Header().Get("Permissions-Policy"); !strings.Contains(got, "camera=()") ||
			strings.Contains(got, "clipboard") || strings.Contains(got, "wake-lock") {
			t.Errorf("%s: Permissions-Policy = %q", tt.name, got)
		}
	}
}

func TestContentSecurityPolicy(t *testing.T) {
	r2 := func(endpoint string) config.R2 {
		return config.R2{Endpoint: endpoint, Bucket: "books", AccessKeyID: "id", SecretAccessKey: "key"}
	}
	for _, tt := range []struct {
		name, baseURL string
		r2            config.R2
		hsts          bool
	}{
		{"production", "https://book.example.com", r2("https://acc.r2.cloudflarestorage.com"), true},
		{"http and MinIO", "http://localhost:8080", r2("http://127.0.0.1:9000"), false},
		{"no storage", "http://localhost:8080", config.R2{}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			d := &app.Deps{Config: &config.Config{AppBaseURL: tt.baseURL, R2: tt.r2}}
			rec := do(t, New(testSPA(), d), "GET", "/")
			if got := rec.Header().Get("Strict-Transport-Security"); (got != "") != tt.hsts ||
				strings.Contains(got, "includeSubDomains") || strings.Contains(got, "preload") {
				t.Errorf("HSTS = %q", got)
			}
			var files []string
			if tt.r2.Configured() {
				files = []string{presignedOrigin(t, tt.r2)}
			}
			got := directives(t, rec.Header().Get("Content-Security-Policy"))
			want := map[string][]string{
				"default-src":     {"'none'"},
				"script-src":      {"'self'", "'wasm-unsafe-eval'"},
				"worker-src":      {"'self'"},
				"manifest-src":    {"'self'"},
				"style-src":       {"'self'", "'unsafe-inline'"},
				"font-src":        {"'self'"},
				"img-src":         append([]string{"'self'", "blob:"}, files...),
				"connect-src":     append([]string{"'self'"}, files...),
				"base-uri":        {"'none'"},
				"form-action":     {"'self'"},
				"frame-ancestors": {"'none'"},
			}
			for name, sources := range want {
				if !slices.Equal(got[name], sources) {
					t.Errorf("%s = %q, want %q", name, got[name], sources)
				}
			}
			if len(got) != len(want) {
				t.Errorf("unexpected directives in %q", got)
			}
		})
	}
}

// presignedOrigin is the origin that the browser really gets for files, so that a
// change of the addressing style in storage.R2 cannot go unnoticed.
func presignedOrigin(t *testing.T, c config.R2) string {
	t.Helper()
	s, err := storage.NewR2(storage.R2Options{
		Endpoint: c.Endpoint, Bucket: c.Bucket, AccessKeyID: c.AccessKeyID.Reveal(), SecretAccessKey: c.SecretAccessKey.Reveal(),
	})
	if err != nil {
		t.Fatal(err)
	}
	const id = "0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90"
	get, err := s.PresignGet(context.Background(), "books/"+id+".pdf", storage.GetOptions{TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	put, err := s.PresignPut(context.Background(), storage.UploadPDFKey(id), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	g, err := url.Parse(get.URL)
	if err != nil {
		t.Fatal(err)
	}
	p, err := url.Parse(put.URL)
	if err != nil || p.Scheme != g.Scheme || p.Host != g.Host {
		t.Fatalf("GET uses %s, PUT %s (%v)", get.URL, put.URL, err)
	}
	return g.Scheme + "://" + g.Host
}
