package book

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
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
	if b.Title != res.Book.Title || b.Title == "a" || len(b.Authors) == 0 || b.PageCount < 1 || len(b.FileSHA256) != 64 || b.FileSizeBytes != int64(len(fixture(t, "text-with-metadata.pdf"))) {
		t.Errorf("got %+v", b)
	}
	if got := e.search(strings.Fields(b.Authors[0])[0]); !slices.Equal(got, []int64{b.ID}) {
		t.Errorf("search by author finds %v", got)
	}
	e.wantObjects("after the upload", storage.BookKey(id), storage.CoverKey(id))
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
	e.wantObjects("after the duplicate", storage.BookKey(id), storage.CoverKey(id))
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
			e.wantObjects("after the upload", storage.BookKey(id))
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
	// The PDF is copied, then the cover fails: as if the server had died there.
	e.store.beforeCopy, e.store.putErr = nil, down
	e.wantError(e.complete(id), 500, "internal_error")
	e.wantObjects("after the failures", storage.UploadPDFKey(id), storage.UploadCoverKey(id), storage.BookKey(id))
	if e.sessions() != 1 || e.books() != 0 || e.count("SELECT attempts FROM uploads") != 0 {
		t.Error("the session was changed")
	}
	e.cleanUp(time.Now())
	e.wantObjects("the cleanup spares a running session", storage.UploadPDFKey(id), storage.UploadCoverKey(id), storage.BookKey(id))

	e.store.putErr = nil
	if res := decode[uploadResult](e, e.complete(id)); res.Status != "created" || res.CoverStatus != "ok" {
		t.Errorf("got %+v", res)
	}
	e.wantObjects("at the end", storage.BookKey(id), storage.CoverKey(id))
}

// Copies of an unfinished attempt must not stay when the session ends otherwise.
func TestCopiesOfAnAbandonedAttempt(t *testing.T) {
	e := newEnv(t, nil)
	pdf := fixture(t, "text-no-metadata.pdf")
	expired, duplicate := e.upload("a.pdf", pdf, "x"), e.upload("a.pdf", pdf, "x")
	for _, id := range []string{expired, duplicate} {
		e.put(storage.BookKey(id), pdf)
		e.put(storage.CoverKey(id), "x")
	}
	winner := e.upload("a.pdf", pdf, "")
	decode[uploadResult](e, e.complete(winner))
	decode[uploadResult](e, e.complete(duplicate))
	e.exec("UPDATE uploads SET expires_at = '2026-01-01 00:00:00'")
	e.wantError(e.complete(expired), 404, "not_found")
	e.cleanUp(time.Now())
	e.wantObjects("at the end", storage.BookKey(winner))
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
	e.wantObjects("same session", storage.BookKey(id))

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
	if res.Status != "skipped_duplicate" || *res.ExistingBookID != other || slices.Contains(e.objects(), storage.BookKey(id)) {
		t.Errorf("got %+v, objects %v", res, e.objects())
	}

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
	expired := e.upload("a.pdf", "x", "x")
	e.exec("UPDATE uploads SET expires_at = '2026-01-01 00:00:00', user_id = NULL") // the admin was deleted
	active := e.upload("a.pdf", "x", "")
	e.put(storage.CoverKey(expired), "x")
	stray := uuid.NewString()
	e.put(storage.UploadPDFKey(stray), "x") // PUT after the session ended
	e.exec("INSERT INTO storage_deletions (key) VALUES (?)", storage.UploadCoverKey(stray))

	e.put(storage.CoverKey(stray), "x")  // the server died in replaceCover
	e.put(storage.CoverKey(active), "x") // or in completeUpload
	e.put(storage.BookKey(stray), "x")   // of a book newer than a restored backup

	keep := []string{pdf, cover, storage.UploadPDFKey(active), storage.CoverKey(active), storage.BookKey(stray)}
	e.cleanUp(time.Now())
	e.wantObjects("young stray objects may stay", append(keep, storage.UploadPDFKey(stray), storage.CoverKey(stray))...)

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
