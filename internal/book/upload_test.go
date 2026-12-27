package book

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/pdfmeta"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

func (s *flakyStorage) Copy(ctx context.Context, src, dst, etag string) error {
	if s.beforeCopy != nil {
		if err := s.beforeCopy(); err != nil {
			return err
		}
	}
	return s.Storage.Copy(ctx, src, dst, etag)
}

func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("../../testdata/pdf", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func (e *env) createUpload(userID int64, body string) *httptest.ResponseRecorder {
	e.Helper()
	return e.do(userID, http.MethodPost, "/uploads", "application/json", body)
}

// put replaces an object of an upload, like the browser.
func (e *env) put(key, content string) {
	e.Helper()
	if err := e.store.Storage.Put(context.Background(), key, strings.NewReader(content), int64(len(content))); err != nil {
		e.Fatal(err)
	}
}

// upload starts a session and uploads what is not empty.
func (e *env) upload(filename, pdf, cover string) (id string) {
	e.Helper()
	body := fmt.Sprintf(`{"filename":%q,"size_bytes":1`, filename)
	if cover != "" {
		body += `,"cover":{"size_bytes":1}`
	}
	rec := e.createUpload(1, body+"}")
	if rec.Code != http.StatusCreated {
		e.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	rec.Code = http.StatusOK // for decode
	id = decode[uploadSession](e, rec).UploadID
	if pdf != "" {
		e.put(storage.UploadPDFKey(id), pdf)
	}
	if cover != "" {
		e.put(storage.UploadCoverKey(id), cover)
	}
	return id
}

func (e *env) complete(id string) *httptest.ResponseRecorder {
	e.Helper()
	return e.do(1, http.MethodPost, "/uploads/"+id+"/complete", "", "")
}

func (e *env) sessions() int { e.Helper(); return e.count("SELECT count(*) FROM uploads") }
func (e *env) books() int    { e.Helper(); return e.count("SELECT count(*) FROM books") }

func (e *env) cleanUp(now time.Time) {
	e.Helper()
	if err := cleanUp(context.Background(), e.deps, now); err != nil {
		e.Fatal(err)
	}
}

func TestUploadAccess(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", "", "")
	for _, target := range []string{"/uploads", "/uploads/" + id + "/complete"} {
		e.wantError(e.do(0, http.MethodPost, target, "application/json", "{}"), 401, "unauthorized")
		e.wantError(e.do(2, http.MethodPost, target, "application/json", "{}"), 403, "forbidden")
	}
	for _, missing := range []string{uuid.NewString(), "x", strings.ToUpper(id), "%2e%2e"} {
		e.wantError(e.complete(missing), 404, "not_found")
	}
	// Of another admin.
	e.exec("UPDATE uploads SET user_id = 2")
	e.wantError(e.complete(id), 404, "not_found")
}

func TestCreateUpload(t *testing.T) {
	e := newEnv(t, nil)
	rec := e.createUpload(1, `{"filename":"Bumi.PDF","size_bytes":1048576,"cover":{"size_bytes":2097152}}`)
	if rec.Code != http.StatusCreated || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, header %v", rec.Code, rec.Header())
	}
	rec.Code = http.StatusOK
	s := decode[uploadSession](e, rec)
	if d := time.Until(s.ExpiresAt); d < 23*time.Hour || d > 24*time.Hour {
		t.Errorf("session expires in %v", d)
	}
	for _, p := range []*presignedPut{s.PDF, s.Cover} {
		if d := time.Until(p.ExpiresAt); p.Method != "PUT" || p.Headers["Content-Type"] == "" || !strings.Contains(p.URL, s.UploadID) || d < 14*time.Minute || d > 15*time.Minute {
			t.Errorf("got %+v", p)
		}
	}
	if rec := e.createUpload(1, `{"filename":"a.pdf","size_bytes":1}`); !strings.Contains(rec.Body.String(), `"cover":null`) {
		t.Errorf("without cover: %s", rec.Body)
	}

	for body, fields := range map[string][]string{
		`{}`:                                  {"filename", "size_bytes"},
		`{"filename":"a.txt","size_bytes":1}`: {"filename"},
		`{"filename":".pdf","size_bytes":1}`:  {"filename"},
		`{"filename":"a.pdf","size_bytes":0}`: {"size_bytes"},
		`{"filename":"` + strings.Repeat("a", 252) + `.pdf","size_bytes":1}`: {"filename"},
		`{"filename":"a.pdf","size_bytes":1,"cover":{}}`:                     {"cover.size_bytes"},
		`{"filename":"a.pdf","size_bytes":1,"cover":null}`:                   {"cover"},
		`{"filename":"a.pdf","size_bytes":1,"cover":{"x":1}}`:                {"cover"},
		`{"filename":"a.pdf","size_bytes":1.5,"x":1}`:                        {"size_bytes", "x"},
	} {
		e.wantError(e.createUpload(1, body), 422, "validation_failed", fields...)
	}
	for body, limit := range map[string]string{
		`{"filename":"a.pdf","size_bytes":1048577}`:                          `"max_bytes":1048576`,
		`{"filename":"a.pdf","size_bytes":1,"cover":{"size_bytes":2097153}}`: `"max_bytes":2097152`,
	} {
		rec := e.createUpload(1, body)
		e.wantError(rec, 413, "payload_too_large")
		if !strings.Contains(rec.Body.String(), limit) {
			t.Errorf("no %s in %s", limit, rec.Body)
		}
	}
	if n := e.sessions(); n != 2 {
		t.Errorf("%d sessions, want 2", n)
	}
	e.exec("DELETE FROM users WHERE id = 1")
	e.wantError(e.createUpload(1, `{"filename":"a.pdf","size_bytes":1}`), 401, "unauthorized")
}

func TestUpload(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-with-metadata.pdf"), jpegImage(t, 60, 80))
	res := decode[uploadResult](e, e.complete(id))
	if res.UploadID != id || res.Status != "created" || res.CoverStatus != "ok" || res.ExistingBookID != nil || res.Book.CoverURL == nil {
		t.Errorf("got %+v", res)
	}
	b := e.get(1, res.Book.ID)
	if n := e.count("SELECT count(*) FROM books WHERE id = ? AND uploaded_by = 1", b.ID); n != 1 {
		t.Error("the uploader is not recorded")
	}
	if b.Title != res.Book.Title || b.Title == "a" || len(b.Authors) == 0 || b.PageCount < 1 || len(b.FileSHA256) != 64 || b.FileSizeBytes != int64(len(fixture(t, "text-with-metadata.pdf"))) {
		t.Errorf("got %+v", b)
	}
	if got := e.search(strings.Fields(b.Authors[0])[0]); !slices.Equal(got, []int64{b.ID}) {
		t.Errorf("search by author finds %v", got)
	}
	files := e.bookFiles(b.ID)
	if len(files) != 2 || strings.Contains(strings.Join(files, " "), id) {
		t.Errorf("the book has the files %q", files)
	}
	e.wantObjects("after the upload", files...)
	if e.sessions() != 0 || e.count("SELECT count(*) FROM storage_deletions") != 0 {
		t.Error("the session is not cleaned up")
	}
	e.wantError(e.complete(id), 404, "not_found")

	// The same file again, with another name and a broken cover.
	again := e.upload("b.pdf", fixture(t, "text-with-metadata.pdf"), "GIF89a")
	dup := decode[uploadResult](e, e.complete(again))
	if dup.Status != "skipped_duplicate" || dup.ExistingBookID == nil || *dup.ExistingBookID != b.ID || dup.Book.ID != b.ID || dup.CoverStatus != "invalid" || *dup.Book.CoverURL != *b.CoverURL {
		t.Errorf("got %+v", dup)
	}
	e.wantObjects("after the duplicate", files...)
	if e.books() != 1 || e.sessions() != 0 {
		t.Errorf("%d books, %d sessions", e.books(), e.sessions())
	}

	// Deleting the book deletes its files, and the file may be uploaded again.
	e.deleteBook(b.ID)
	e.wantObjects("after deleting the book")
	if res := decode[uploadResult](e, e.complete(e.upload("c.pdf", fixture(t, "text-with-metadata.pdf"), ""))); res.Status != "created" || res.CoverStatus != "missing" || res.Book.CoverURL != nil {
		t.Errorf("got %+v", res)
	}
}

func TestCoverNeverFailsTheUpload(t *testing.T) {
	for name, c := range map[string]struct{ cover, status string }{
		"not sent":   {"", "missing"},
		"no JPEG":    {"<html>", "invalid"},
		"cut off":    {jpegImage(t, 60, 80)[:300], "invalid"},
		"too large":  {jpegImage(t, 60, 80) + strings.Repeat("x", MaxCoverBytes), "invalid"},
		"huge image": {withSize(t, jpegImage(t, 60, 80), 65535, 65535), "invalid"},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, nil)
			id := e.upload("Judul Buku.pdf", fixture(t, "text-no-metadata.pdf"), "x")
			if err := e.store.Delete(t.Context(), storage.UploadCoverKey(id)); err != nil {
				t.Fatal(err)
			}
			if c.cover != "" {
				e.put(storage.UploadCoverKey(id), c.cover)
			}
			res := decode[uploadResult](e, e.complete(id))
			if res.Status != "created" || res.CoverStatus != c.status || res.Book.CoverURL != nil || res.Book.Title != "Judul Buku" {
				t.Errorf("got %+v", res)
			}
			if files := e.bookFiles(res.Book.ID); len(files) != 1 {
				t.Errorf("the book has the files %q", files)
			} else {
				e.wantObjects("after the upload", files...)
			}
		})
	}
}

func TestRefusedFiles(t *testing.T) {
	e := newEnv(t, nil)
	good := fixture(t, "text-no-metadata.pdf")
	for _, c := range []struct {
		pdf    string
		status int
		code   string
	}{
		{fixture(t, "not-a-pdf.pdf"), 422, "invalid_pdf"},
		{fixture(t, "corrupt-truncated.pdf"), 422, "invalid_pdf"},
		{fixture(t, "encrypted-user-password.pdf"), 422, "password_protected"},
		{good + strings.Repeat(" ", 1<<20), 413, "payload_too_large"}, // more than declared
	} {
		id := e.upload("a.pdf", c.pdf, "x")
		e.wantError(e.complete(id), c.status, c.code)
		e.wantObjects(c.code)
		e.wantError(e.complete(id), 404, "not_found")
	}
	if e.books() != 0 || e.sessions() != 0 {
		t.Errorf("%d books, %d sessions", e.books(), e.sessions())
	}
	if res := decode[uploadResult](e, e.complete(e.upload("a.pdf", fixture(t, "encrypted-owner-password-only.pdf"), ""))); res.Status != "created" {
		t.Errorf("owner password: %+v", res)
	}
}

func TestIncompleteUpload(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", "", "x")
	e.wantError(e.complete(id), 409, "upload_incomplete")
	e.wantObjects("cover is kept", storage.UploadCoverKey(id))
	e.put(storage.UploadPDFKey(id), fixture(t, "text-no-metadata.pdf"))
	decode[uploadResult](e, e.complete(id))
}

// The presigned URL still works while the server reads the file.
func TestPDFReplacedDuringProcessing(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	e.store.beforeCopy = func() error {
		e.put(storage.UploadPDFKey(id), "not checked")
		return nil
	}
	e.wantError(e.complete(id), 409, "upload_incomplete")
	if e.books() != 0 || e.sessions() != 1 {
		t.Errorf("%d books, %d sessions", e.books(), e.sessions())
	}
	e.store.beforeCopy = nil
	e.wantError(e.complete(id), 422, "invalid_pdf") // now it is
	e.wantObjects("at the end")
}

func TestStorageFailuresKeepTheUpload(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), jpegImage(t, 60, 80))
	down := errors.New("storage is down")

	e.store.beforeCopy = func() error { return down }
	e.wantError(e.complete(id), 500, "internal_error")
	e.store.beforeCopy, e.store.putErr = nil, down
	e.wantError(e.complete(id), 500, "internal_error")
	uploaded := []string{storage.UploadPDFKey(id), storage.UploadCoverKey(id)}
	e.wantObjects("after the failures", uploaded...)
	if e.sessions() != 1 || e.books() != 0 || e.count("SELECT attempts FROM uploads") != 0 {
		t.Error("the session was changed")
	}
	e.cleanUp(time.Now())
	e.wantObjects("the cleanup spares a running session", uploaded...)

	e.store.putErr = nil
	res := decode[uploadResult](e, e.complete(id))
	if res.Status != "created" || res.CoverStatus != "ok" {
		t.Errorf("got %+v", res)
	}
	e.wantObjects("at the end", e.bookFiles(res.Book.ID)...)
}

// bookFiles returns the keys of a book.
func (e *env) bookFiles(id int64) []string {
	e.Helper()
	var pdf, cover string
	if err := e.db.Read().QueryRowContext(context.Background(), "SELECT storage_key, cover_key FROM books WHERE id = ?", id).Scan(&pdf, &cover); err != nil {
		e.Fatal(err)
	}
	return slices.DeleteFunc([]string{pdf, cover}, func(key string) bool { return key == "" })
}

// complete is called n times at once for each of the ids.
func (e *env) completeAll(ids ...string) (byStatus map[string]int) {
	e.Helper()
	byStatus = map[string]int{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, id := range ids {
		wg.Go(func() {
			rec := e.complete(id)
			status := fmt.Sprint(rec.Code)
			if rec.Code == http.StatusOK {
				status = decode[uploadResult](e, rec).Status
			}
			mu.Lock()
			defer mu.Unlock()
			byStatus[status]++
		})
	}
	wg.Wait()
	return byStatus
}

func TestConcurrentCompletion(t *testing.T) {
	e := newEnv(t, nil)
	pdf := fixture(t, "text-no-metadata.pdf")
	id := e.upload("a.pdf", pdf, "")
	if got := e.completeAll(id, id, id); got["created"] != 1 || got["404"] != 2 {
		t.Errorf("same session: %v", got)
	}
	if n := len(e.objects()); n != 1 {
		t.Errorf("same session: %d objects", n)
	}

	other := pdf + "\n"
	if got := e.completeAll(e.upload("a.pdf", other, ""), e.upload("b.pdf", other, ""), e.upload("c.pdf", other, "")); got["created"] != 1 || got["skipped_duplicate"] != 2 {
		t.Errorf("same file: %v", got)
	}
	if n := len(e.objects()); n != 2 || e.books() != 2 {
		t.Errorf("%d objects, %d books", n, e.books())
	}
}

// The database decides, even without the lock of this process.
func TestSameFileFromAnotherProcess(t *testing.T) {
	e := newEnv(t, nil)
	pdf := fixture(t, "text-no-metadata.pdf")
	id := e.upload("a.pdf", pdf, "")
	var other int64
	e.store.beforeCopy = func() error {
		other, _, _ = e.addBook("Lebih cepat", false)
		meta, _, err := (&handlers{Deps: e.deps}).inspect(context.Background(), upload{id: id, filename: "a.pdf"})
		if err == nil {
			e.exec("UPDATE books SET file_sha256 = ? WHERE id = ?", meta.SHA256, other)
		}
		return err
	}
	res := decode[uploadResult](e, e.complete(id))
	if res.Status != "skipped_duplicate" || *res.ExistingBookID != other {
		t.Errorf("got %+v", res)
	}
	e.wantObjects("the copy is not used", e.bookFiles(other)...)

	// The session ends meanwhile.
	id = e.upload("a.pdf", pdf+"\n", "")
	e.store.beforeCopy = func() error {
		e.exec("DELETE FROM uploads")
		return nil
	}
	e.wantError(e.complete(id), 404, "not_found")
	if e.books() != 1 {
		t.Errorf("%d books, want 1", e.books())
	}
	e.wantObjects("the copy is deleted, the upload not yet", append(e.bookFiles(other), storage.UploadPDFKey(id))...)
}

func TestRepeatedAttempts(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	e.exec("UPDATE uploads SET attempts = ?", maxAttempts) // the server died each time
	e.wantError(e.complete(id), 422, "pdf_too_complex")
	e.wantObjects("at the end")
}

// Running out of time or memory may be temporary, but not forever.
func TestResourceLimit(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	failure := pdfmeta.ErrResourceLimit
	extractPDF = func(context.Context, io.ReadSeeker, string) (pdfmeta.Metadata, error) {
		return pdfmeta.Metadata{}, failure
	}
	defer func() { extractPDF = pdfmeta.Extract }()
	for range maxAttempts - 1 {
		e.wantError(e.complete(id), 500, "internal_error")
	}
	failure = errors.New("disk error") // does not count
	e.wantError(e.complete(id), 500, "internal_error")
	e.wantObjects("kept", storage.UploadPDFKey(id))
	failure = pdfmeta.ErrResourceLimit
	e.wantError(e.complete(id), 422, "pdf_too_complex")
	e.wantObjects("at the end")

	id = e.upload("a.pdf", "x", "")
	failure = pdfmeta.ErrTooComplex
	e.wantError(e.complete(id), 422, "pdf_too_complex")
	if e.sessions() != 0 {
		t.Error("the session still exists")
	}
}

func TestTemporaryFilesAreRemoved(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	e := newEnv(t, nil)
	check := func(what string) {
		t.Helper()
		// The directories of t.TempDir are elsewhere: they were created before.
		files, err := filepath.Glob(filepath.Join(dir, "agam-upload-*"))
		if err != nil || len(files) > 0 {
			t.Errorf("%s: %v, %v", what, files, err)
		}
	}
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	e.store.beforeCopy = func() error { check("while processing"); return nil }
	decode[uploadResult](e, e.complete(id))
	e.wantError(e.complete(e.upload("a.pdf", "x", "")), 422, "invalid_pdf")
	check("at the end")
	t.Setenv("TMPDIR", filepath.Join(dir, "missing"))
	id = e.upload("a.pdf", "x", "")
	e.wantError(e.complete(id), 500, "internal_error")
	if e.sessions() != 1 {
		t.Error("the session is gone")
	}
}

// The client disconnects while it waits for the upload before.
func TestAbortedCompletion(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	unlock, err := lockProcessing(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if _, err := (&handlers{Deps: e.deps}).process(ctx, 1, id); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v", err)
	}
	unlock()
	decode[uploadResult](e, e.complete(id))
}

func TestUploadRateLimit(t *testing.T) {
	e := newEnv(t, nil)
	for range uploadsPerMin / 2 {
		if rec := e.createUpload(1, `{"filename":"a.pdf","size_bytes":1}`); rec.Code != http.StatusCreated {
			t.Fatalf("status %d", rec.Code)
		}
		e.wantError(e.complete("x"), 404, "not_found")
	}
	for _, rec := range []*httptest.ResponseRecorder{e.createUpload(1, `{}`), e.complete("x")} {
		e.wantError(rec, 429, "rate_limited")
		if s := rec.Header().Get("Retry-After"); s != "60" && s != "59" || !strings.Contains(rec.Body.String(), `"retry_after_seconds":`+s) {
			t.Errorf("Retry-After %q: %s", s, rec.Body)
		}
	}
}

func TestRateLimiter(t *testing.T) {
	now := time.Unix(0, 0)
	l := newRateLimiter(2, time.Minute)
	l.now = func() time.Time { return now }
	for _, step := range []struct {
		at   time.Duration
		user int64
		wait time.Duration
	}{
		{0, 1, 0}, {50 * time.Second, 1, 0}, {55 * time.Second, 1, 5 * time.Second}, {55 * time.Second, 2, 0},
		{60 * time.Second, 1, 0}, {61 * time.Second, 1, 49 * time.Second}, {5 * time.Minute, 1, 0},
	} {
		now = time.Unix(0, 0).Add(step.at)
		if got := l.take(step.user); got != step.wait {
			t.Errorf("user %d at %v waits %v, want %v", step.user, step.at, got, step.wait)
		}
	}
}

func TestCleanup(t *testing.T) {
	e := newEnv(t, nil)
	_, pdf, cover := e.addBook("Tetap", true)
	e.upload("a.pdf", "x", "x")
	e.exec("UPDATE uploads SET expires_at = '2026-01-01 00:00:00', user_id = NULL") // the admin was deleted
	active := e.upload("a.pdf", "x", "")
	stray := uuid.NewString()
	e.put(storage.UploadPDFKey(stray), "x") // PUT after the session ended
	e.exec("INSERT INTO storage_deletions (key) VALUES (?)", storage.UploadCoverKey(stray))

	keep := []string{pdf, cover, storage.UploadPDFKey(active)}
	e.cleanUp(time.Now())
	e.wantObjects("young stray objects may stay", append(keep, storage.UploadPDFKey(stray))...)

	// In a day all are old, but a session that still exists protects its objects.
	e.exec("UPDATE uploads SET expires_at = '2126-01-01 00:00:00'")
	e.cleanUp(time.Now().Add(25 * time.Hour))
	e.wantObjects("a day later", keep...)
}

func TestCleanupWhileTheStorageFails(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", "x", "x")
	e.store.deleteErr = errors.New("storage is down")
	later := time.Now().Add(25 * time.Hour)
	if err := cleanUp(context.Background(), e.deps, later); !errors.Is(err, e.store.deleteErr) {
		t.Errorf("err = %v", err)
	}
	e.wantObjects("still there", storage.UploadPDFKey(id), storage.UploadCoverKey(id))
	e.store.deleteErr = nil
	e.cleanUp(later)
	e.wantObjects("at the end")
}

// More than one batch, and an upload in progress is waited for.
func TestStartCleanup(t *testing.T) {
	e := newEnv(t, nil)
	e.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
		INSERT INTO storage_deletions (key) SELECT 'uploads/00000000-0000-0000-0000-' || printf('%012d', i) || '.pdf' FROM n`)
	unlock, err := lockProcessing(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	StartCleanup(context.Background(), e.deps)() // does not wait for the lock
	if n := e.count("SELECT count(*) FROM storage_deletions"); n != 250 {
		t.Errorf("%d left", n)
	}
	stop := StartCleanup(context.Background(), e.deps)
	unlock()
	for deadline := time.Now().Add(30 * time.Second); e.count("SELECT count(*) FROM storage_deletions") > 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("not cleaned up at the start")
		}
	}
	stop()
}

// The storage connection breaks off.
func TestTruncatedDownload(t *testing.T) {
	e := newEnv(t, nil)
	id := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	e.deps.Storage = truncating{e.store}
	if _, err := (&handlers{Deps: e.deps}).process(t.Context(), 1, id); err == nil || !strings.Contains(err.Error(), "bytes of") {
		t.Errorf("err = %v", err)
	}
	if e.sessions() != 1 {
		t.Error("the session is gone")
	}
}

type truncating struct{ storage.Storage }

func (s truncating) Open(ctx context.Context, key string, rng storage.Range) (*storage.Object, error) {
	o, err := s.Storage.Open(ctx, key, rng)
	if err == nil {
		_ = o.Body.Close()
		o.Body = io.NopCloser(bytes.NewReader([]byte("%PDF-")))
	}
	return o, err
}

// A database that knows nothing of the bucket, for example because the name of the
// replica is wrong, must not empty it.
func TestCleanupWithAnotherDatabase(t *testing.T) {
	e := newEnv(t, nil)
	var files []string
	for range 5 {
		id := uuid.NewString()
		files = append(files, storage.BookKey(id), storage.CoverKey(id))
	}
	for _, key := range files {
		e.put(key, "x")
	}
	e.cleanUp(time.Now().Add(1000 * time.Hour))
	e.wantObjects("at the end", files...)
}

// The database is restored to each point in the life of a book, but the storage is
// not. No PDF or cover that existed may disappear, whatever happens then.
func TestRestoredDatabaseKeepsFiles(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	pdf := fixture(t, "text-no-metadata.pdf")
	live := filepath.Join(dir, "live.db")
	e := newEnvWith(t, nil, openFile(t, live))
	copier, err := sql.Open("sqlite", live) // the driver of package db
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = copier.Close() }()
	var backups []string
	backup := func() {
		path := filepath.Join(dir, fmt.Sprintf("%d.db", len(backups)))
		if _, err := copier.ExecContext(ctx, "VACUUM INTO ?", path); err != nil {
			t.Fatal(err)
		}
		backups = append(backups, path)
	}
	// Within the requests: before the files are stored, and before they are saved.
	e.store.beforeCopy = func() error { backup(); return nil }
	e.store.afterPut = backup

	backup()
	id := e.upload("a.pdf", pdf, jpegImage(t, 60, 80))
	backup()
	book := decode[uploadResult](e, e.complete(id)).Book.ID
	backup()
	decode[Detail](e, e.putCover(book, jpegImage(t, 50, 50)))
	backup()
	files := e.bookFiles(book)
	// Also with the uploaded file still there, or again: its URL works for a while.
	content := map[string]string{storage.UploadPDFKey(id): pdf, storage.UploadCoverKey(id): "x", files[0]: pdf, files[1]: jpegImage(t, 50, 50)}
	if len(backups) != 7 {
		t.Fatalf("%d backups", len(backups))
	}

	for i, path := range backups {
		for _, uploaded := range []string{"", pdf, "%PDF-broken"} {
			for _, action := range []string{"nothing", "complete", "same file"} {
				t.Run(fmt.Sprintf("%d %.6s %s", i, uploaded, action), func(t *testing.T) {
					copied := filepath.Join(t.TempDir(), "l.db")
					data, err := os.ReadFile(path)
					if err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(copied, data, 0o600); err != nil {
						t.Fatal(err)
					}
					e := newEnvWith(t, nil, openFile(t, copied))
					for key, data := range content {
						if !strings.HasPrefix(key, storage.UploadsPrefix) {
							e.put(key, data)
						} else if uploaded != "" && key == storage.UploadPDFKey(id) {
							e.put(key, uploaded)
						}
					}
					switch action {
					case "complete":
						e.complete(id)
					case "same file":
						decode[uploadResult](e, e.complete(e.upload("b.pdf", pdf, "")))
					}
					e.cleanUp(time.Now().Add(25 * time.Hour))
					e.cleanUp(time.Now().Add(1000 * time.Hour))
					for _, key := range files {
						o, err := e.store.Open(ctx, key, storage.Range{})
						if err != nil {
							t.Errorf("%s is lost: %v", key, err)
							continue
						}
						got, err := io.ReadAll(o.Body)
						_ = o.Body.Close()
						if err != nil || string(got) != content[key] {
							t.Errorf("%s was replaced", key)
						}
					}
				})
			}
		}
	}
}

func openFile(t *testing.T, path string) *db.DB {
	t.Helper()
	d, err := db.Open(context.Background(), path, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func TestInvisibleTitle(t *testing.T) {
	e := newEnv(t, nil)
	for i, name := range []string{"\u3164\u3164.pdf", "\u115f\u1160.pdf"} {
		id := e.upload("x.pdf", fixture(t, "text-no-metadata.pdf")+strings.Repeat("\n", i), "")
		e.exec("UPDATE uploads SET filename = ?", name)
		if b := decode[uploadResult](e, e.complete(id)).Book; b.Title != "Tanpa judul" {
			t.Errorf("%q: title %q", name, b.Title)
		}
	}
}

// Nobody can correct the text of a PDF before it is stored, so as much of it as
// possible is kept.
func TestInsertBookKeepsText(t *testing.T) {
	const malayalam = "\u0d05\u0d35\u0d28\u0d4d\u200d" // ends in a joiner that belongs to it
	e := newEnv(t, nil)
	for i, tt := range []struct{ in, want string }{
		{malayalam, malayalam},
		{"Laskar Pelangi\u200d", "Laskar Pelangi"},
		{"\ufeffLaskar Pelangi\u200f\u00ad ", "Laskar Pelangi"},
		{"Laskar\u3164Pelangi", "Laskar Pelangi"},
		{"\u202aLaskar\nPelangi\u202c", "Laskar Pelangi"},
	} {
		var id int64
		e.write(func(ctx context.Context, tx *sql.Tx) (err error) {
			meta := pdfmeta.Metadata{
				Title: tt.in, Authors: []string{"\u200b", tt.in}, Keywords: []string{tt.in, "\u3164"},
				PageCount: 1, Size: 1, SHA256: fmt.Sprintf("%064d", i),
			}
			id, err = insertBook(ctx, tx, upload{userID: 1}, meta, fmt.Sprintf("books/%d.pdf", i), "")
			return err
		})
		b := e.get(1, id)
		if b.Title != tt.want || !slices.Equal(b.Authors, []string{tt.want}) || !slices.Equal(b.Tags, []string{tt.want}) {
			t.Errorf("%+q: title %+q, authors %+q, tags %+q", tt.in, b.Title, b.Authors, b.Tags)
		}
	}
}

// pdfWith returns a PDF of one page with the entries in its Info dictionary, and
// with XMP if that is given.
func pdfWith(info string, xmp ...string) string {
	metadata := strings.Join(xmp, "")
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>", "<< " + info + " >>",
		fmt.Sprintf("<< /Type /Metadata /Subtype /XML /Length %d >>\nstream\n%s\nendstream", len(metadata), metadata),
	}
	pdf, xref := "%PDF-1.7\n", "0000000000 65535 f \n"
	for i, object := range objects {
		xref += fmt.Sprintf("%010d 00000 n \n", len(pdf))
		pdf += fmt.Sprintf("%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	return fmt.Sprintf("%sxref\n0 6\n%strailer\n<< /Size 6 /Root 1 0 R /Info 4 0 R >>\nstartxref\n%d\n%%%%EOF\n", pdf, xref, len(pdf))
}

// imprintOf writes what the book has as "publisher|year|series|number".
func imprintOf(b Detail) string {
	s := b.Publisher + "|"
	if b.PublishedYear != nil {
		s += fmt.Sprint(*b.PublishedYear)
	}
	s += "|"
	if b.Series != nil {
		s += *b.Series
	}
	s += "|"
	if b.SeriesIndex != nil {
		s += fmt.Sprint(*b.SeriesIndex)
	}
	return s
}

func TestUploadSavesImprint(t *testing.T) {
	e := newEnv(t, nil)
	long := strings.Repeat("p", maxName+1)
	for _, tt := range []struct{ name, pdf, want string }{
		{"calibre", fixture(t, "tools/calibre-xmp.pdf"), "Penerbit Contoh|2005|Seri Contoh|2.5"},
		{"ExifTool", fixture(t, "tools/exiftool-prism.pdf"), "Penerbit Contoh|2005|Seri Contoh|4"},
		{"WeasyPrint", fixture(t, "tools/weasyprint-custom-metadata.pdf"), "Penerbit Contoh|2005|Seri Contoh|3"},
		{"only dates of the file", fixture(t, "tools/typst-date.pdf"), "|||"},
		{"number 0", pdfWith("/Series (Prekuel) /SeriesIndex (0)"), "||Prekuel|0"},
		{"longest names", pdfWith("/Publisher (" + long[1:] + ") /Series (" + long[1:] + ")"), long[1:] + "||" + long[1:] + "|"},
		{"too long", pdfWith("/Publisher (" + long + ") /Series (" + long + ") /SeriesIndex 1"), "|||"},
		{"damaged", pdfWith("/Publisher <FFFEFFFE00> /Year (99999) /Series (Sastra) /SeriesIndex (-1)"), "||Sastra|"},
		{"number only", pdfWith("/CreationDate (D:20190501) /SeriesIndex 1"), "|||"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := e.complete(e.upload("a.pdf", tt.pdf, ""))
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			res := decode[uploadResult](e, rec)
			if got := imprintOf(e.get(1, res.Book.ID)); res.Status != statusCreated || got != tt.want {
				t.Errorf("%s: got %q, want %q", res.Status, got, tt.want)
			}
		})
	}
	if ids := e.search("Prekuel"); len(ids) != 1 {
		t.Errorf("the search for the series found %d books", len(ids))
	}
}

// selfPublished has the structure of a book that its author published on the day on
// which WeasyPrint made the file, with XMP of their own.
func selfPublished(rights string) string {
	xmp := `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:calibre="http://calibre-ebook.com/xmp-namespace" xmlns:calibreSI="http://calibre-ebook.com/xmp-namespace-series-index">
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Kebun Contoh: 12 Resep</rdf:li></rdf:Alt></dc:title><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Buku 3 dari Seri Kebun.</rdf:li></rdf:Alt></dc:description>` + rights + `
<dc:creator><rdf:Seq><rdf:li>Sari Contoh</rdf:li></rdf:Seq></dc:creator><dc:subject><rdf:Bag><rdf:li>Kebun</rdf:li><rdf:li>Resep</rdf:li></rdf:Bag></dc:subject>
<dc:publisher><rdf:Bag><rdf:li>Penerbit Contoh</rdf:li></rdf:Bag></dc:publisher><dc:language><rdf:Bag><rdf:li>en</rdf:li></rdf:Bag></dc:language>
<dc:date><rdf:Seq><rdf:li>2026-03-04</rdf:li></rdf:Seq></dc:date><xmp:CreateDate>2026-03-04</xmp:CreateDate><xmp:ModifyDate>2026-03-04</xmp:ModifyDate>
<calibre:series rdf:parseType="Resource"><rdf:value>Seri Kebun</rdf:value><calibreSI:series_index>3.00</calibreSI:series_index></calibre:series>
</rdf:Description></rdf:RDF></x:xmpmeta>`
	return pdfWith("/Title (Kebun Contoh: 12 Resep) /Publisher (Penerbit Contoh) /Series (Seri Kebun) /SeriesIndex (3) /CreationDate (D:20260304000000+07'00')", xmp)
}

func TestUploadOfSelfPublishedBook(t *testing.T) {
	e := newEnv(t, nil)
	for rights, want := range map[string]string{
		`<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">© 2026 Sari Contoh</rdf:li></rdf:Alt></dc:rights>`: "Penerbit Contoh|2026|Seri Kebun|3",
		"": "Penerbit Contoh||Seri Kebun|3",
	} {
		res := decode[uploadResult](e, e.complete(e.upload("a.pdf", selfPublished(rights), "")))
		b := e.get(1, res.Book.ID)
		if got := imprintOf(b); got != want || b.Language != "en" || b.Title != "Kebun Contoh: 12 Resep" || b.Description != "Buku 3 dari Seri Kebun." ||
			!slices.Equal(b.Authors, []string{"Sari Contoh"}) || !slices.Equal(b.Tags, []string{"Kebun", "Resep"}) {
			t.Errorf("rights %q: got %q, want %q; %+v", rights, got, want, b)
		}
	}
}

// Without a usable language in the PDF, the book has that of the column.
func TestInsertBookLanguage(t *testing.T) {
	e := newEnv(t, nil)
	for i, tt := range []struct{ in, want string }{{"en", "en"}, {"zh-Hant", "zh-Hant"}, {"", "id"}, {"Inggris", "id"}} {
		var id int64
		e.write(func(ctx context.Context, tx *sql.Tx) (err error) {
			meta := pdfmeta.Metadata{Title: "T", Language: tt.in, PageCount: 1, SHA256: fmt.Sprintf("%064d", i)}
			id, err = insertBook(ctx, tx, upload{userID: 1}, meta, fmt.Sprintf("books/%d.pdf", i), "")
			return err
		})
		if b := e.get(1, id); b.Language != tt.want {
			t.Errorf("%q: got %q, want %q", tt.in, b.Language, tt.want)
		}
	}
	if e.count("SELECT count(*) FROM pragma_table_info('books') WHERE name = 'language' AND dflt_value = ?", "'"+defaultLanguage+"'") != 1 {
		t.Error("the column has another default")
	}
}

// insertBook does not rely on what pdfmeta promises.
func TestInsertBookDropsBadImprint(t *testing.T) {
	e := newEnv(t, nil)
	number := func(n float64) *float64 { return &n }
	long := strings.Repeat("p", maxName+1)
	for i, tt := range []struct {
		meta pdfmeta.Metadata
		want string
	}{
		{pdfmeta.Metadata{Publisher: "Balai\nPustaka ", PublishedYear: maxYear, Series: "\u202aSastra", SeriesIndex: number(1.5)}, "Balai Pustaka|2100|Sastra|1.5"},
		{pdfmeta.Metadata{Publisher: long, PublishedYear: maxYear + 1, Series: long, SeriesIndex: number(1)}, "|||"},
		{pdfmeta.Metadata{Publisher: "\u200b", PublishedYear: -1, Series: "S", SeriesIndex: number(-1)}, "||S|"},
		{pdfmeta.Metadata{Series: "S", SeriesIndex: number(math.NaN())}, "||S|"},
		{pdfmeta.Metadata{Series: "S", SeriesIndex: number(math.Inf(1))}, "||S|"},
		{pdfmeta.Metadata{SeriesIndex: number(1)}, "|||"},
	} {
		tt.meta.Title, tt.meta.PageCount, tt.meta.SHA256 = "T", 1, fmt.Sprintf("%064d", i)
		var id int64
		e.write(func(ctx context.Context, tx *sql.Tx) (err error) {
			id, err = insertBook(ctx, tx, upload{userID: 1}, tt.meta, fmt.Sprintf("books/%d.pdf", i), "")
			return err
		})
		if got := imprintOf(e.get(1, id)); got != tt.want {
			t.Errorf("%d: got %.300q, want %q", i, got, tt.want)
		}
	}
}
