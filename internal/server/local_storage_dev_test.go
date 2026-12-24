//go:build dev

package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

func TestLocalStorageSecurity(t *testing.T) {
	const page = "http://localhost:5173"
	l, err := storage.NewLocalFS(storage.LocalFSOptions{
		Dir: t.TempDir(), BaseURL: "http://127.0.0.1:8080" + storage.LocalFSPath, AllowedOrigins: []string{page},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	h := New(testSPA(), &app.Deps{Config: &config.Config{AppBaseURL: page}, Storage: l})

	csp := directives(t, do(t, h, "GET", "/").Header().Get(cspHeader))
	for _, name := range []string{"img-src", "connect-src"} {
		if got := strings.Join(csp[name], " "); !strings.HasSuffix(got, " http://127.0.0.1:8080") {
			t.Errorf("%s = %q", name, got)
		}
	}

	key := storage.UploadPDFKey("0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90")
	put, err := l.PresignPut(context.Background(), key, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	get, err := l.PresignGet(context.Background(), key, storage.GetOptions{TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		method, url, origin string
		status              int
	}{
		{"PUT", put.URL, "https://evil.example", 403},
		{"GET", get.URL, page, 404}, // nothing was stored
		{"OPTIONS", put.URL, page, 204},
		{"PUT", put.URL, page, 200},
		{"GET", get.URL, page, 200},
	} {
		r := httptest.NewRequest(tt.method, tt.url, strings.NewReader("%PDF-1.7"))
		r.Header.Set("Origin", tt.origin)
		r.Header.Set("Sec-Fetch-Site", "cross-site")
		r.Header.Set("Content-Type", put.Headers["Content-Type"])
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != tt.status {
			t.Errorf("%s from %s: %d %s, want %d", tt.method, tt.origin, rec.Code, rec.Body, tt.status)
		}
		// Only this directive, so that a browser can show the PDF itself.
		if got := rec.Header().Get(cspHeader); tt.status == http.StatusOK && got != "frame-ancestors 'none'" {
			t.Errorf("%s: CSP %q", tt.method, got)
		}
	}
}
