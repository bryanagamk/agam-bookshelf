package server

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
)

const (
	jsBody = "console.log('the original script')"
	brBody = "pretend this is brotli" // the server never looks inside
)

func gzipped(t *testing.T, s string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	_, _ = zw.Write([]byte(s))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func compressedSPA(t *testing.T) fstest.MapFS {
	t.Helper()
	file := func(b []byte) *fstest.MapFile { return &fstest.MapFile{Data: b} }
	return fstest.MapFS{
		"index.html":           file([]byte("<title>spa</title>")),
		"index.html.gz":        file(gzipped(t, "<title>spa</title>")),
		"index.html.br":        file([]byte(brBody)),
		"assets/app-1a.js":     file([]byte(jsBody)),
		"assets/app-1a.js.gz":  file(gzipped(t, jsBody)),
		"assets/app-1a.js.br":  file([]byte(brBody)),
		"assets/gz-1a.css":     file([]byte("a{}")),
		"assets/gz-1a.css.gz":  file(gzipped(t, "a{}")),
		"assets/plain-1a.js":   file([]byte("1")),
		"assets/font.woff2":    file([]byte("font")),
		"assets/font.woff2.gz": file([]byte("must not be used")),
		"favicon.svg":          file([]byte("<svg/>")),
		"favicon.svg.gz":       file(gzipped(t, "<svg/>")),
		"d.json":               file([]byte("{}")),
		"d.json.gz":            file(gzipped(t, "{}")),
		"m.wasm":               file([]byte("wasm")),
		"m.wasm.gz":            file(gzipped(t, "wasm")),
		"w.mjs":                file([]byte("1")),
		"w.mjs.gz":             file(gzipped(t, "1")),
	}
}

// send makes a request over a real connection, so Content-Length and body-less
// answers are checked as a client sees them. The header pairs are key, value.
func send(t *testing.T, srv *httptest.Server, method, target string, header ...string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+target, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < len(header); i += 2 {
		req.Header.Add(header[i], header[i+1])
	}
	tr := &http.Transport{DisableCompression: true}
	defer tr.CloseIdleConnections()
	res, err := tr.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("%s %s: read body: %v", method, target, err)
	}
	return res, string(body)
}

func newServer(t *testing.T, h http.Handler) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv
}

func TestStaticNegotiation(t *testing.T) {
	srv := newServer(t, New(compressedSPA(t), nil))
	tests := []struct{ accept, js, css string }{ // css has no brotli copy
		{"", "", ""},
		{"gzip", "gzip", "gzip"},
		{"br", "br", ""},
		{"gzip, deflate, br, zstd", "br", "gzip"},
		{"GZIP", "gzip", "gzip"},
		{"x-gzip", "gzip", "gzip"},
		{"deflate, zstd", "", ""},
		{"*", "br", "gzip"},
		{"br;q=0, *", "gzip", "gzip"},
		{"gzip;q=0, *", "br", ""},
		{"*;q=0", "", ""},
		{"gzip, *;q=0", "gzip", "gzip"},
		{"gzip;q=0", "", ""},
		{"gzip;q=0.000, br ; q=0", "", ""},
		{"br;q=0.5, gzip;q=0.8", "gzip", "gzip"},
		{"gzip;q=0.5", "gzip", "gzip"},
		{"gzip;Q=0.5", "gzip", "gzip"},
		{"identity", "", ""},
		{"identity;q=1, *;q=0.5", "", ""},
		{"identity;q=0.5, gzip;q=1", "gzip", "gzip"},
		{"identity, gzip", "gzip", "gzip"},
		{"identity;q=0", "", ""}, // nothing acceptable: the original, not 406
		{"gzip;q=NaN, br;q=2", "", ""},
		{"gzip;q=, br;level=1", "", ""},
		{",, gzip,", "gzip", "gzip"},
	}
	for _, tt := range tests {
		for target, want := range map[string]string{"/assets/app-1a.js": tt.js, "/assets/gz-1a.css": tt.css} {
			var header []string
			if tt.accept != "" {
				header = []string{"Accept-Encoding", tt.accept}
			}
			res, _ := send(t, srv, http.MethodGet, target, header...)
			if got := res.Header.Get("Content-Encoding"); res.StatusCode != http.StatusOK || got != want {
				t.Errorf("%s, Accept-Encoding %q: status %d, Content-Encoding %q, want %q", target, tt.accept, res.StatusCode, got, want)
			}
			if got := res.Header.Values("Vary"); len(got) != 1 || got[0] != "Accept-Encoding" {
				t.Errorf("%s, Accept-Encoding %q: Vary = %q", target, tt.accept, got)
			}
		}
	}

	res, _ := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", "gzip", "Accept-Encoding", "br;q=0.1")
	if got := res.Header.Get("Content-Encoding"); got != "gzip" {
		t.Errorf("two header lines: Content-Encoding = %q, want gzip", got)
	}
}

func TestStaticRepresentations(t *testing.T) {
	srv := newServer(t, New(compressedSPA(t), nil))
	bodies := map[string]string{"identity": jsBody, "gzip": string(gzipped(t, jsBody)), "br": brBody}
	etags := map[string]string{}
	for enc, want := range bodies {
		get, body := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", enc)
		if body != want {
			t.Errorf("%s: body = %q, want %q", enc, body, want)
		}
		if ct := get.Header.Get("Content-Type"); ct != "text/javascript; charset=utf-8" {
			t.Errorf("%s: Content-Type = %q", enc, ct)
		}
		if cc := get.Header.Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
			t.Errorf("%s: Cache-Control = %q", enc, cc)
		}
		if cl := get.Header.Get("Content-Length"); cl != strconv.Itoa(len(want)) {
			t.Errorf("%s: Content-Length = %q, want %d", enc, cl, len(want))
		}
		etag := get.Header.Get("ETag")
		for other, e := range etags {
			if e == etag {
				t.Errorf("%s and %s share the ETag %s", enc, other, e)
			}
		}
		if !strings.HasPrefix(etag, `"`) {
			t.Errorf("%s: ETag = %q, want a strong one", enc, etag)
		}
		etags[enc] = etag

		head, body := send(t, srv, http.MethodHead, "/assets/app-1a.js", "Accept-Encoding", enc)
		if body != "" || head.StatusCode != http.StatusOK {
			t.Errorf("%s: HEAD status %d, body %q", enc, head.StatusCode, body)
		}
		for _, k := range []string{"Content-Type", "Content-Length", "Content-Encoding", "ETag", "Vary", "Cache-Control", "Accept-Ranges"} {
			if g, h := get.Header.Get(k), head.Header.Get(k); g != h {
				t.Errorf("%s: %s: GET %q, HEAD %q", enc, k, g, h)
			}
		}

		part, body := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", enc, "Range", "bytes=2-5")
		if part.StatusCode != http.StatusPartialContent || body != want[2:6] {
			t.Errorf("%s: range: status %d, body %q, want %q", enc, part.StatusCode, body, want[2:6])
		}
		if cr, w := part.Header.Get("Content-Range"), "bytes 2-5/"+strconv.Itoa(len(want)); cr != w {
			t.Errorf("%s: Content-Range = %q, want %q", enc, cr, w)
		}
		if ce := part.Header.Get("Content-Encoding"); ce != get.Header.Get("Content-Encoding") || part.Header.Get("ETag") != etag {
			t.Errorf("%s: range: Content-Encoding %q, ETag %q", enc, ce, part.Header.Get("ETag"))
		}

		bad, _ := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", enc, "Range", "bytes=9999-")
		if bad.StatusCode != http.StatusRequestedRangeNotSatisfiable || bad.Header.Get("Content-Encoding") != "" {
			t.Errorf("%s: bad range: status %d, Content-Encoding %q", enc, bad.StatusCode, bad.Header.Get("Content-Encoding"))
		}
		failed, body := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", enc, "If-Match", `"other"`)
		if failed.StatusCode != http.StatusPreconditionFailed || body != "" {
			t.Errorf("%s: If-Match: status %d, body %q", enc, failed.StatusCode, body)
		}
	}

	for asked := range bodies {
		for cached, etag := range etags {
			res, body := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", asked, "If-None-Match", etag)
			if asked != cached {
				if res.StatusCode != http.StatusOK || body != bodies[asked] {
					t.Errorf("asked %s with the ETag of %s: status %d", asked, cached, res.StatusCode)
				}
				continue
			}
			if res.StatusCode != http.StatusNotModified || body != "" || res.Header.Get("ETag") != etag ||
				res.Header.Get("Vary") != "Accept-Encoding" || !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
				t.Errorf("%s: want a 304 with ETag, Vary and Cache-Control, got %d %v", asked, res.StatusCode, res.Header)
			}
			// If-Range with the ETag of another encoding must not mix the bytes.
			for other, otherTag := range etags {
				res, body := send(t, srv, http.MethodGet, "/assets/app-1a.js", "Accept-Encoding", asked, "Range", "bytes=0-1", "If-Range", otherTag)
				if other != asked && (res.StatusCode != http.StatusOK || body != bodies[asked]) {
					t.Errorf("asked %s, If-Range of %s: status %d", asked, other, res.StatusCode)
				}
			}
		}
	}
}

func TestStaticIndexCompressed(t *testing.T) {
	srv := newServer(t, New(compressedSPA(t), nil))
	for _, target := range []string{"/", "/index.html", "/books/42"} {
		res, body := send(t, srv, http.MethodGet, target, "Accept-Encoding", "gzip")
		if res.StatusCode != http.StatusOK || res.Header.Get("Content-Encoding") != "gzip" || body != string(gzipped(t, "<title>spa</title>")) {
			t.Errorf("%s: status %d, headers %v", target, res.StatusCode, res.Header)
		}
		if ct := res.Header.Get("Content-Type"); ct != "text/html; charset=utf-8" {
			t.Errorf("%s: Content-Type = %q", target, ct)
		}
		if cc := res.Header.Get("Cache-Control"); cc != "no-cache" {
			t.Errorf("%s: Cache-Control = %q", target, cc)
		}
		again, _ := send(t, srv, http.MethodGet, target, "Accept-Encoding", "gzip", "If-None-Match", res.Header.Get("ETag"))
		if again.StatusCode != http.StatusNotModified || again.Header.Get("Cache-Control") != "no-cache" {
			t.Errorf("%s: revalidation: status %d, headers %v", target, again.StatusCode, again.Header)
		}
	}
}

func TestStaticContentTypes(t *testing.T) {
	srv := newServer(t, New(compressedSPA(t), nil))
	for target, want := range map[string]string{
		"/assets/gz-1a.css": "text/css; charset=utf-8",
		"/favicon.svg":      "image/svg+xml",
		"/d.json":           "application/json",
		"/m.wasm":           "application/wasm",
		"/w.mjs":            "text/javascript; charset=utf-8",
	} {
		res, _ := send(t, srv, http.MethodGet, target, "Accept-Encoding", "gzip")
		if ct := res.Header.Get("Content-Type"); ct != want || res.Header.Get("Content-Encoding") != "gzip" {
			t.Errorf("%s: Content-Type %q (want %q), Content-Encoding %q", target, ct, want, res.Header.Get("Content-Encoding"))
		}
	}
}

func TestStaticNotCompressed(t *testing.T) {
	srv := newServer(t, newRouter(compressedSPA(t), nil, func(r chi.Router, _ *app.Deps) {
		r.Get("/ping", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"secret":"` + strings.Repeat("a", 4096) + `"}`))
		})
	}))
	// Without copies (dev and test builds), other file types, API answers.
	for _, target := range []string{"/assets/plain-1a.js", "/assets/font.woff2", "/api/ping", "/api/nope", "/healthz"} {
		res, body := send(t, srv, http.MethodGet, target, "Accept-Encoding", "gzip, br")
		if ce, v := res.Header.Get("Content-Encoding"), res.Header.Get("Vary"); ce != "" || strings.Contains(v, "Accept-Encoding") {
			t.Errorf("%s: Content-Encoding %q, Vary %q", target, ce, v)
		}
		if target == "/assets/font.woff2" && body != "font" {
			t.Errorf("%s: body %q", target, body)
		}
	}
	// The copies are not files of their own.
	for _, target := range []string{"/assets/app-1a.js.gz", "/assets/app-1a.js.br", "/index.html.gz", "/favicon.svg.gz"} {
		if res, _ := send(t, srv, http.MethodGet, target); res.StatusCode != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", target, res.StatusCode)
		}
	}
}
