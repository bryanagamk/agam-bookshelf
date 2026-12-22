package storage

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const devOrigin = "http://localhost:5173"

// newLocalFS returns a LocalFS whose Handler is served at /_storage.
func newLocalFS(t *testing.T, dir string, secret []byte) *LocalFS {
	t.Helper()
	srv := httptest.NewUnstartedServer(nil)
	l, err := NewLocalFS(LocalFSOptions{
		Dir:            dir,
		BaseURL:        "http://" + srv.Listener.Addr().String() + "/_storage/",
		Secret:         secret,
		AllowedOrigins: []string{devOrigin},
	})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("/_storage/", l.Handler())
	srv.Config.Handler = mux
	srv.Start()
	t.Cleanup(func() {
		srv.Close()
		_ = l.Close()
	})
	return l
}

func TestLocalFSContract(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "new", "dir")
	testContract(t, newLocalFS(t, dir, nil))
	left, err := os.ReadDir(filepath.Join(dir, tmpDir))
	if err != nil || len(left) != 0 {
		t.Errorf("temporary files left: %v, %v", left, err)
	}
}

// Keys cannot name a path outside the directory; symlinks must not lead there
// either.
func TestLocalFSSymlinkEscape(t *testing.T) {
	outside, dir := t.TempDir(), t.TempDir()
	id := newID()
	secret := filepath.Join(outside, id+".pdf")
	if err := os.WriteFile(secret, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	l := newLocalFS(t, dir, nil)
	if err := os.Symlink(secret, filepath.Join(dir, "uploads", id+".pdf")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "books")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "books")); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{UploadPDFKey(id), BookKey(id)} {
		if _, err := l.Open(t.Context(), key, Range{}); err == nil {
			t.Errorf("Open %s follows the symlink", key)
		}
		if _, err := l.Stat(t.Context(), key); err == nil {
			t.Errorf("Stat %s follows the symlink", key)
		}
		p, err := l.PresignGet(t.Context(), key, GetOptions{TTL: time.Minute})
		if err != nil {
			t.Fatal(err)
		}
		if resp, body := send(t, p, nil, nil); resp.StatusCode != http.StatusInternalServerError || strings.Contains(body, "secret") {
			t.Errorf("GET %s: %d %q", key, resp.StatusCode, body)
		}
	}
	if err := l.Put(t.Context(), BookKey(newID()), strings.NewReader("x"), 1); err == nil {
		t.Error("Put follows the symlink")
	}
	if err := l.Delete(t.Context(), BookKey(id)); err == nil {
		t.Error("Delete follows the symlink")
	}
	for info, err := range l.List(t.Context(), BooksPrefix) {
		if err == nil {
			t.Errorf("List follows the symlink: %+v", info)
		}
	}
	if b, err := os.ReadFile(secret); err != nil || string(b) != "secret" {
		t.Errorf("outside file: %q, %v", b, err)
	}
}

func TestLocalFSHandlerTraversal(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "secret.pdf"), []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := newLocalFS(t, filepath.Join(dir, "store"), nil).Handler()
	for _, path := range []string{
		"/_storage/../secret.pdf", "/_storage/books/../../secret.pdf", "/_storage/%2e%2e/secret.pdf",
		"/_storage/books/..%2f..%2fsecret.pdf", "/_storage//etc/passwd", "/_storage/", "/_storage", "/", "/etc/passwd",
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), `"not_found"`) {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
	}
}

func TestLocalFSCORS(t *testing.T) {
	l := newLocalFS(t, t.TempDir(), nil)
	key := BookKey(newID())
	mustPut(t, l, key, "0123456789")
	p, err := l.PresignGet(t.Context(), key, GetOptions{TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	for origin, want := range map[string]string{devOrigin: devOrigin, "https://evil.example": ""} {
		resp, _ := send(t, p, nil, func(r *http.Request) {
			r.Method = http.MethodOptions
			r.Header.Set("Origin", origin)
			r.Header.Set("Access-Control-Request-Method", "PUT")
			r.Header.Set("Access-Control-Request-Headers", "content-type")
		})
		if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") != want {
			t.Errorf("preflight from %s: %d %v", origin, resp.StatusCode, resp.Header)
		}
		if want != "" && (!strings.Contains(resp.Header.Get("Access-Control-Allow-Methods"), "PUT") ||
			resp.Header.Get("Access-Control-Allow-Headers") != "Content-Type, Range") {
			t.Errorf("preflight headers: %v", resp.Header)
		}
		resp, _ = send(t, p, nil, func(r *http.Request) {
			r.Header.Set("Origin", origin)
			r.Header.Set("Range", "bytes=0-1")
		})
		if resp.StatusCode != http.StatusPartialContent || resp.Header.Get("Access-Control-Allow-Origin") != want {
			t.Errorf("GET from %s: %d %v", origin, resp.StatusCode, resp.Header)
		}
		exposed := resp.Header.Get("Access-Control-Expose-Headers")
		if strings.Contains(exposed, "Content-Range") != (want != "") {
			t.Errorf("GET from %s exposes %q", origin, exposed)
		}
	}
}

func TestLocalFSChunkedPut(t *testing.T) {
	l := newLocalFS(t, t.TempDir(), nil)
	p, err := l.PresignPut(t.Context(), BookKey(newID()), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if resp, _ := send(t, p, onlyReader{strings.NewReader("x")}, nil); resp.StatusCode != http.StatusLengthRequired {
		t.Errorf("status %d, want 411 as from S3", resp.StatusCode)
	}
}

// With a fixed secret, URLs survive a restart; with another secret they do not
// work.
func TestLocalFSSecret(t *testing.T) {
	dir, key := t.TempDir(), BookKey(newID())
	a := newLocalFS(t, dir, []byte("one"))
	mustPut(t, a, key, "x")
	p, err := a.PresignGet(t.Context(), key, GetOptions{TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	for secret, want := range map[string]int{"one": 200, "two": 403, "": 403} {
		w := httptest.NewRecorder()
		newLocalFS(t, dir, []byte(secret)).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, p.URL, nil))
		if w.Code != want {
			t.Errorf("secret %q: status %d, want %d", secret, w.Code, want)
		}
	}
}

func TestNewLocalFSValidation(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for name, o := range map[string]LocalFSOptions{
		"no dir":      {BaseURL: "http://localhost/_storage"},
		"dir is file": {Dir: file, BaseURL: "http://localhost/_storage"},
		"no URL":      {Dir: t.TempDir()},
		"relative":    {Dir: t.TempDir(), BaseURL: "/_storage"},
		"query":       {Dir: t.TempDir(), BaseURL: "http://localhost/?a=b"},
	} {
		if _, err := NewLocalFS(o); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
