package book

import (
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

func (e *env) getFile(userID int64, target string) *httptest.ResponseRecorder {
	e.Helper()
	return e.do(userID, http.MethodGet, target, "", "")
}

func (e *env) wantRedirect(rec *httptest.ResponseRecorder, key, cacheControl string) *url.URL {
	e.Helper()
	u, err := url.Parse(rec.Header().Get("Location"))
	if rec.Code != http.StatusFound || err != nil || !strings.HasSuffix(u.Path, key) || rec.Header().Get("Cache-Control") != cacheControl || rec.Body.Len() > 0 {
		e.Fatalf("got %d %v %q, want %s with %q", rec.Code, rec.Header(), rec.Body, key, cacheControl)
	}
	return u
}

func TestFileAccess(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, cover := e.addBook("Buku", true)
	plain, _, _ := e.addBook("Tanpa cover", false)
	decode[Detail](e, e.patch(id, `{"download_allowed":true}`)) // else see TestDownloadPermission
	for _, what := range []string{"file", "cover"} {
		rec := e.getFile(0, fmt.Sprintf("/books/%d/%s", id, what))
		e.wantError(rec, 401, "unauthorized")
		if rec.Header().Get("Location") != "" {
			t.Error("a redirect without a login")
		}
		for _, missing := range []string{"999", "0", "x"} {
			rec := e.getFile(2, "/books/"+missing+"/"+what)
			e.wantError(rec, 404, "not_found")
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("header %v", rec.Header())
			}
		}
	}
	rec := e.getFile(2, fmt.Sprintf("/books/%d/cover", plain))
	e.wantError(rec, 404, "not_found")
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("the browser may remember that there is no cover")
	}
	for query, want := range map[string]string{"": "inline", "?disposition=inline": "inline", "?disposition=attachment": "attachment"} {
		u := e.wantRedirect(e.getFile(2, fmt.Sprintf("/books/%d/file%s", id, query)), pdf, "no-store")
		if got := u.Query().Get("disposition"); got != want+`; filename="Buku.pdf"` {
			t.Errorf("%s: %s", query, got)
		}
	}
	for _, query := range []string{"?disposition=", "?disposition=x", "?disposition=Inline"} {
		e.wantError(e.getFile(2, fmt.Sprintf("/books/%d/file%s", id, query)), 422, "validation_failed", "disposition")
	}
	e.wantRedirect(e.getFile(2, fmt.Sprintf("/books/%d/cover", id)), cover, "no-store")

	e.exec("UPDATE books SET storage_key = 'x'")
	e.wantError(e.getFile(2, fmt.Sprintf("/books/%d/file", id)), 500, "internal_error")
	if strings.Contains(e.log.String(), "signature") {
		t.Errorf("a presigned URL in the log: %s", e.log)
	}
}

// Only the redirect under the URL of the current cover may be cached.
func TestCoverCaching(t *testing.T) {
	e := newEnv(t, nil)
	id, _, oldKey := e.addBook("A", true)
	target := func(b Detail) string { return strings.TrimPrefix(*b.CoverURL, "/api") }
	before := target(e.get(2, id))
	e.wantRedirect(e.getFile(2, before), oldKey, coverCacheControl)

	after := target(decode[Detail](e, e.putCover(id, jpegImage(t, 60, 80))))
	if before == after {
		t.Fatal("the URL did not change")
	}
	var key string
	if err := e.db.Read().QueryRowContext(t.Context(), "SELECT cover_key FROM books WHERE id = ?", id).Scan(&key); err != nil {
		t.Fatal(err)
	}
	e.wantRedirect(e.getFile(2, after), key, coverCacheControl)
	e.wantRedirect(e.getFile(2, before), key, "no-store")
	e.wantRedirect(e.getFile(2, strings.Split(after, "?")[0]+"?v="), key, "no-store")
}

func TestContentDisposition(t *testing.T) {
	long := strings.Repeat("é", 300)
	for title, want := range map[string]struct{ ascii, name string }{
		"Bumi Manusia":                       {"Bumi Manusia", "Bumi Manusia"},
		"Laskar Pelangi.PDF":                 {"Laskar Pelangi", "Laskar Pelangi"},
		`Go: "The Good" / a\b*?<|>`:          {"Go The Good a b", "Go The Good a b"},
		"../../etc/passwd":                   {"etc passwd", "etc passwd"},
		"a\r\nSet-Cookie: x=1\x00":           {"a Set-Cookie x=1", "a Set-Cookie x=1"},
		`x"; filename="evil.exe`:             {"x ; filename= evil.exe", "x ; filename= evil.exe"},
		"Les Misérables":                     {"Les Miserables", "Les Misérables"},
		"100% Go's (1)":                      {"100_ Go's (1)", "100% Go's (1)"},
		"雪国":                                 {"buku-7", "雪国"},
		"Go 雪国":                              {"Go __", "Go 雪国"},
		"gambar\u202efdp.exe":                {"gambarfdp.exe", "gambarfdp.exe"},
		"nul":                                {"_nul", "_nul"},
		"COM1.x":                             {"_COM1.x", "_COM1.x"},
		"Console":                            {"Console", "Console"},
		"Cön":                                {"_Con", "Cön"},
		"Áux.x":                              {"_Aux.x", "Áux.x"},
		".hidden...":                         {"hidden", "hidden"},
		"":                                   {"buku-7", "buku-7"},
		"\u200b?/":                           {"buku-7", "buku-7"},
		".pdf":                               {"pdf", "pdf"},
		long:                                 {strings.Repeat("e", 100), long[:200]},
		strings.Repeat("a", 199) + "e\u0301": {strings.Repeat("a", 199), strings.Repeat("a", 199)},
	} {
		got := contentDisposition("attachment", title, 7)
		for _, c := range []byte(got) {
			if c < ' ' || c > '~' {
				t.Fatalf("%q: byte %#x in %q", title, c, got)
			}
		}
		if ascii := `attachment; filename="` + want.ascii + `.pdf"`; got != ascii && !strings.HasPrefix(got, ascii+"; filename*=UTF-8''") {
			t.Errorf("%q: %s", title, got)
		}
		// The package mime decodes filename* and returns it as filename.
		disposition, params, err := mime.ParseMediaType(got)
		if err != nil || disposition != "attachment" || len(params) != 1 {
			// Both parameters are given to it separately because it refuses duplicates.
			_, ext, _ := strings.Cut(got, "; filename*=")
			_, params, err = mime.ParseMediaType("attachment; filename*=" + ext)
		}
		if err != nil || params["filename"] != want.name+".pdf" {
			t.Errorf("%q: %v, %v from %s", title, params, err, got)
		}
	}
}

func FuzzContentDisposition(f *testing.F) {
	f.Add("Bumi: \"Manusia\"\r\n")
	f.Add("\u202e.\u0301 雪%41")
	f.Fuzz(func(t *testing.T, title string) {
		name := safeFilename(title)
		if len(name) > maxFilenameBytes+1 || !utf8.ValidString(name) || strings.ContainsAny(name, "/\\:*?\"<>|\r\n\x00") || strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".") {
			t.Errorf("%q becomes %q", title, name)
		}
		got := contentDisposition("inline", title, 1)
		if strings.Count(got, `"`) != 2 || strings.ContainsFunc(got, func(r rune) bool { return r < ' ' || r > '~' }) {
			t.Errorf("%q becomes %q", title, got)
		}
	})
}

// readRanges reads a book like pdf.js: one request to the API per range, whose
// redirect it follows to the storage.
func (e *env) readRanges() {
	e.Helper()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie("login"); err == nil && c.Value == "2" {
			r = r.WithContext(auth.WithUser(r.Context(), auth.User{ID: 2, Role: auth.RoleReader}))
		}
		e.h.ServeHTTP(w, r)
	}))
	defer api.Close()
	pdf := fixture(e.T, "text-with-metadata.pdf")
	res := decode[uploadResult](e, e.complete(e.upload("a.pdf", pdf, jpegImage(e.T, 60, 80))))
	decode[Detail](e, e.patch(res.Book.ID, `{"title":"Bumi \"Manusia\" 雪 100%","download_allowed":true}`))

	jar, err := cookiejar.New(nil)
	if err != nil {
		e.Fatal(err)
	}
	u, err := url.Parse(api.URL)
	if err != nil {
		e.Fatal(err)
	}
	jar.SetCookies(u, []*http.Cookie{{Name: "login", Value: "2"}})
	client := &http.Client{Jar: jar}
	get := func(target, byteRange string) (*http.Response, string) {
		e.Helper()
		req, err := http.NewRequestWithContext(e.Context(), http.MethodGet, api.URL+target, nil)
		if err != nil {
			e.Fatal(err)
		}
		if byteRange != "" {
			req.Header.Set("Range", byteRange)
		}
		resp, err := client.Do(req)
		if err != nil {
			e.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			e.Fatal(err)
		}
		return resp, string(body)
	}

	target := fmt.Sprintf("/books/%d/file", res.Book.ID)
	var read strings.Builder
	size := len(pdf)/50 + 1
	for start := 0; start < len(pdf); start += size {
		end := min(start+size, len(pdf)) - 1
		resp, body := get(target, fmt.Sprintf("bytes=%d-%d", start, end))
		if resp.StatusCode != http.StatusPartialContent || resp.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", start, end, len(pdf)) {
			e.Fatalf("range %d-%d: %d %v", start, end, resp.StatusCode, resp.Header)
		}
		read.WriteString(body)
	}
	if read.String() != pdf {
		e.Error("the ranges are not the file")
	}
	resp, body := get(target+"?disposition=attachment", "")
	want := `attachment; filename="Bumi Manusia _ 100_.pdf"; filename*=UTF-8''Bumi%20Manusia%20%E9%9B%AA%20100%25.pdf`
	if body != pdf || resp.Header.Get("Content-Type") != "application/pdf" || resp.Header.Get("Accept-Ranges") != "bytes" || resp.Header.Get("Content-Disposition") != want {
		e.Errorf("download: %d bytes, %v", len(body), resp.Header)
	}
	if resp, body := get(strings.TrimPrefix(*res.Book.CoverURL, "/api"), ""); body != jpegImage(e.T, 60, 80) || resp.Header.Get("Content-Type") != "image/jpeg" {
		e.Errorf("cover: %d bytes, %v", len(body), resp.Header)
	}
	if strings.Contains(strings.ToLower(e.log.String()), "signature") {
		e.Errorf("a presigned URL in the log: %s", e.log)
	}
}

func TestReadRangesLocal(t *testing.T) {
	e := newEnv(t, nil)
	var local http.Handler
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { local.ServeHTTP(w, r) }))
	defer srv.Close()
	l, err := storage.NewLocalFS(storage.LocalFSOptions{Dir: t.TempDir(), BaseURL: srv.URL + storage.LocalFSPath})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	local, e.store.Storage = l.Handler(), l
	e.readRanges()
}

func TestReadRangesS3(t *testing.T) {
	e := newEnv(t, nil)
	e.useS3()
	e.readRanges()
}
