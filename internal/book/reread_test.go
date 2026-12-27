package book

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/pdfmeta"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

func (s *flakyStorage) Open(ctx context.Context, key string, rng storage.Range) (*storage.Object, error) {
	if s.beforeOpen != nil {
		if err := s.beforeOpen(ctx, key); err != nil {
			return nil, err
		}
	}
	return s.Storage.Open(ctx, key, rng)
}

// oldBook adds a listed book with this PDF, or without a file.
func (e *env) oldBook(pdf string) (id int64, key string) {
	e.Helper()
	id, key, _ = e.addBook("Judul Lama", false)
	if pdf == "" {
		if err := e.store.Storage.Delete(context.Background(), key); err != nil {
			e.Fatal(err)
		}
	} else {
		e.put(key, pdf)
	}
	e.exec("INSERT INTO pdf_rereads (book_id) VALUES (?)", id)
	return id, key
}

// listed returns the books on the list as "id:attempts".
func (e *env) listed() (s string) {
	e.Helper()
	if err := e.db.Read().QueryRowContext(context.Background(), "SELECT coalesce(group_concat(book_id || ':' || attempts, ' ' ORDER BY book_id), '') FROM pdf_rereads").Scan(&s); err != nil {
		e.Fatal(err)
	}
	return s
}

var shortWaits = rereadWaits{first: time.Millisecond, longest: 2 * time.Millisecond, upload: time.Millisecond}

// reread is one run of the server, until the list is empty or ctx is done.
func (e *env) reread(ctx context.Context) *reread {
	e.Helper()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	r := &reread{handlers: &handlers{Deps: e.deps}, waits: shortWaits}
	r.run(ctx)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		e.Fatalf("not finished, listed: %s\n%.3000s", e.listed(), e.log)
	}
	return r
}

func (e *env) wantCounts(r *reread, read, filled, skipped int) {
	e.Helper()
	if r.read != read || r.filled != filled || r.skipped != skipped {
		e.Errorf("read %d, filled %d, skipped %d; want %d, %d, %d\n%s", r.read, r.filled, r.skipped, read, filled, skipped, e.log)
	}
	if want := fmt.Sprintf("finished=true read=%d filled=%d skipped=%d", read, filled, skipped); !strings.Contains(e.log.String(), want) {
		e.Errorf("no %q in the log:\n%s", want, e.log)
	}
}

func replaceExtract(t *testing.T, f func(context.Context, io.ReadSeeker, string) (pdfmeta.Metadata, error)) {
	t.Helper()
	extractPDF = f
	t.Cleanup(func() { extractPDF = pdfmeta.Extract })
}

func TestReread(t *testing.T) {
	e := newEnv(t, nil)
	calibre := fixture(t, "tools/calibre-xmp.pdf") // Penerbit Contoh|2005|Seri Contoh|2.5
	tests := []struct{ name, pdf, has, want string }{
		{"nothing", calibre, "", "Penerbit Contoh|2005|Seri Contoh|2.5"},
		{"WeasyPrint", fixture(t, "tools/weasyprint-custom-metadata.pdf"), "", "Penerbit Contoh|2005|Seri Contoh|3"},
		{"nulls", calibre, "publisher = NULL, series = NULL", "Penerbit Contoh|2005|Seri Contoh|2.5"},
		{"publisher", calibre, "publisher = 'Milik Saya'", "Milik Saya|2005|Seri Contoh|2.5"},
		{"year", calibre, "published_year = 1999", "Penerbit Contoh|1999|Seri Contoh|2.5"},
		{"another series", calibre, "series = 'Lain'", "Penerbit Contoh|2005|Lain|"},
		{"another series with a number", calibre, "series = 'Lain', series_index = 7", "Penerbit Contoh|2005|Lain|7"},
		{"the same series", calibre, "series = 'seri contoh'", "Penerbit Contoh|2005|seri contoh|2.5"},
		{"the same series with number 0", calibre, "series = 'Seri Contoh', series_index = 0", "Penerbit Contoh|2005|Seri Contoh|0"},
		{"all", calibre, "publisher = 'P', published_year = 1, series = 'S', series_index = 1", "P|1|S|1"},
		{"nothing in the PDF", fixture(t, "text-with-metadata.pdf"), "", "|||"},
	}
	ids := make([]int64, len(tests))
	before := make([]Detail, len(tests))
	for i, tt := range tests {
		ids[i], _ = e.oldBook(tt.pdf)
		if tt.has != "" {
			e.write(func(ctx context.Context, tx *sql.Tx) error {
				return db.BooksFTS.Update(ctx, tx, ids[i], func() error {
					_, err := tx.ExecContext(ctx, "UPDATE books SET "+tt.has+" WHERE id = ?", ids[i])
					return err
				})
			})
		}
		before[i] = e.get(1, ids[i])
	}
	unlisted, _, _ := e.addBook("Buku Baru", false)

	e.wantCounts(e.reread(t.Context()), 11, 9, 0)
	if s := e.listed(); s != "" {
		t.Errorf("still listed: %s", s)
	}
	for i, tt := range tests {
		b := e.get(1, ids[i])
		if got := imprintOf(b); got != tt.want {
			t.Errorf("%s: got %q, want %q", tt.name, got, tt.want)
		}
		// Search cursors recognize a changed book by updated_at.
		if changed := imprintOf(b) != imprintOf(before[i]); changed == b.UpdatedAt.Equal(before[i].UpdatedAt) {
			t.Errorf("%s: changed %v, updated_at %v and before %v", tt.name, changed, b.UpdatedAt, before[i].UpdatedAt)
		}
		// These PDFs also have a title, authors, a language and so on.
		for _, name := range changedFields(before[i], b) {
			if !slices.Contains([]string{"publisher", "published_year", "series", "series_index"}, name) {
				t.Errorf("%s: %s has changed", tt.name, name)
			}
		}
	}
	if b := e.get(1, unlisted); imprintOf(b) != "|||" {
		t.Errorf("a book that is not listed has changed: %s", imprintOf(b))
	}
	if n := len(e.search("Contoh")); n != 7 { // two had this series before
		t.Errorf("the search for the series found %d books", n)
	}

	// Once is enough.
	e.exec("UPDATE books SET publisher = ''")
	e.store.beforeOpen = func(context.Context, string) error { t.Error("a PDF was read again"); return nil }
	e.log.Reset()
	if e.reread(t.Context()); e.log.Len() > 0 {
		t.Errorf("without old books, the log has %s", e.log)
	}
}

func TestRereadKeepsEditsMadeMeanwhile(t *testing.T) {
	e := newEnv(t, nil)
	id, _ := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	replaceExtract(t, func(ctx context.Context, f io.ReadSeeker, name string) (pdfmeta.Metadata, error) {
		if rec := e.patch(id, `{"publisher":"Dari Pengguna","series":"Seri Pengguna"}`); rec.Code != http.StatusOK {
			t.Errorf("status %d: %s", rec.Code, rec.Body)
		}
		return pdfmeta.Extract(ctx, f, name)
	})
	e.wantCounts(e.reread(t.Context()), 1, 1, 0)
	if got := imprintOf(e.get(1, id)); got != "Dari Pengguna|2005|Seri Pengguna|" {
		t.Errorf("got %q", got)
	}
}

func TestRereadOfDeletedBook(t *testing.T) {
	e := newEnv(t, nil)
	id, _ := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	other, _ := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	replaceExtract(t, func(ctx context.Context, f io.ReadSeeker, name string) (pdfmeta.Metadata, error) {
		if e.count("SELECT count(*) FROM books WHERE id = ?", id) > 0 {
			e.deleteBook(id)
		}
		return pdfmeta.Extract(ctx, f, name)
	})
	e.wantCounts(e.reread(t.Context()), 1, 1, 0)
	if got := imprintOf(e.get(1, other)); got != "Penerbit Contoh|2005|Seri Contoh|2.5" {
		t.Errorf("the other book has %q", got)
	}
}

// None of these stops the book after them, or is tried forever.
func TestRereadSkipsUnusableFiles(t *testing.T) {
	good := fixture(t, "tools/calibre-xmp.pdf")
	for _, tt := range []struct {
		name, pdf string
		err       error // of extractPDF
		opened    int
	}{
		{"damaged", fixture(t, "corrupt-truncated.pdf"), nil, 1},
		{"password", fixture(t, "encrypted-user-password.pdf"), nil, 1},
		{"too large", good + strings.Repeat("\n", 1<<20), nil, 1}, // the limit of newEnv is 1 MB
		{"too complex", good + "\n", pdfmeta.ErrTooComplex, 1},
		{"missing", "", nil, maxAttempts},
		{"out of memory or time", good + "\n", pdfmeta.ErrResourceLimit, maxAttempts},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t, nil)
			bad, badKey := e.oldBook(tt.pdf)
			after, _ := e.oldBook(good)
			opened := 0
			e.store.beforeOpen = func(_ context.Context, key string) error {
				if key == badKey {
					opened++
				}
				return nil
			}
			replaceExtract(t, func(ctx context.Context, f io.ReadSeeker, name string) (pdfmeta.Metadata, error) {
				if tt.err != nil && opened > 0 && e.count("SELECT count(*) FROM pdf_rereads WHERE book_id = ? AND attempts = ?", bad, opened) == 1 &&
					size(t, f) == int64(len(tt.pdf)) {
					return pdfmeta.Metadata{}, tt.err
				}
				return pdfmeta.Extract(ctx, f, name)
			})
			e.wantCounts(e.reread(t.Context()), 1, 1, 1)
			if opened != tt.opened {
				t.Errorf("opened %d times, want %d", opened, tt.opened)
			}
			if a, b := imprintOf(e.get(1, bad)), imprintOf(e.get(1, after)); a != "|||" || b != "Penerbit Contoh|2005|Seri Contoh|2.5" {
				t.Errorf("got %q and %q", a, b)
			}
			if !strings.Contains(e.log.String(), fmt.Sprintf("cannot be read, the book stays as it is\" book_id=%d ", bad)) {
				t.Errorf("the log does not name the book:\n%s", e.log)
			}
			if strings.Contains(e.log.String(), "the server stopped") {
				t.Errorf("the log has another reason:\n%s", e.log)
			}
		})
	}
}

func size(t *testing.T, f io.Seeker) int64 {
	t.Helper()
	n, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// While the storage does not work at all, no attempt counts.
func TestRereadAfterOutage(t *testing.T) {
	e := newEnv(t, nil)
	for range 2 {
		e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	}
	failures := 0
	e.store.beforeOpen = func(context.Context, string) error {
		if failures++; failures <= 50 {
			return errors.New("storage is down")
		}
		return nil
	}
	e.wantCounts(e.reread(t.Context()), 2, 2, 0)
}

// The storage answers, but the files cannot be read. The books take turns, so that
// this must last long before the first one is given up.
func TestRereadTakesTurns(t *testing.T) {
	e := newEnv(t, nil)
	keys := map[string]int{}
	for i := range 3 {
		_, key := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
		keys[key] = i + 1
	}
	order := ""
	e.store.beforeOpen = func(_ context.Context, key string) error {
		if i := keys[key]; i > 0 {
			order += fmt.Sprint(i)
			return errors.New("connection reset")
		}
		return nil
	}
	e.wantCounts(e.reread(t.Context()), 0, 0, 3)
	if order != "123123123" {
		t.Errorf("order %s", order)
	}
	// Also after a book was given up, the next one waits.
	if n := strings.Count(e.log.String(), "trying again later"); n != 9 {
		t.Errorf("waited %d times, want 9", n)
	}
}

func TestRereadWaitsLonger(t *testing.T) {
	e := newEnv(t, nil)
	e.oldBook("")
	r := &reread{handlers: &handlers{Deps: e.deps}, waits: rereadWaits{first: 20 * time.Millisecond, longest: 50 * time.Millisecond}}
	r.run(t.Context())
	for _, want := range []string{"wait=20ms", "wait=40ms", "wait=50ms"} {
		if strings.Count(e.log.String(), want) != 1 {
			t.Errorf("not once %s:\n%s", want, e.log)
		}
	}
}

// Attempts are counted before they start, so a PDF that kills the server does not
// do that forever, and the other books come first after a restart.
func TestRereadCountsCrashes(t *testing.T) {
	e := newEnv(t, nil)
	bad, badKey := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	good, _ := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	first := ""
	e.store.beforeOpen = func(_ context.Context, key string) error {
		if first == "" {
			first = e.listed()
		}
		if key == badKey {
			t.Error("the bad PDF was read again")
		}
		return nil
	}
	e.exec("UPDATE pdf_rereads SET attempts = ? WHERE book_id = ?", maxAttempts, bad)
	e.wantCounts(e.reread(t.Context()), 1, 1, 1)
	if want := fmt.Sprintf("%d:%d %d:1", bad, maxAttempts, good); first != want {
		t.Errorf("while the first PDF is read, the list is %q, want %q", first, want)
	}
}

// Stopping the server interrupts the work, which is not the fault of the book.
func TestRereadGoesOnAfterRestart(t *testing.T) {
	e := newEnv(t, nil)
	pdf := fixture(t, "tools/calibre-xmp.pdf")
	a, _ := e.oldBook(pdf)
	b, bKey := e.oldBook(pdf)
	want := fmt.Sprintf("%d:0", b)

	for _, during := range []string{"download", "parsing"} {
		for range maxAttempts + 1 {
			started := make(chan struct{})
			hang := func(ctx context.Context) error {
				close(started)
				<-ctx.Done()
				return ctx.Err()
			}
			e.store.beforeOpen = func(ctx context.Context, key string) error {
				if during == "download" && key == bKey {
					return hang(ctx)
				}
				return ctx.Err()
			}
			replaceExtract(t, func(ctx context.Context, f io.ReadSeeker, name string) (pdfmeta.Metadata, error) {
				if during == "parsing" {
					return pdfmeta.Metadata{}, hang(ctx)
				}
				return pdfmeta.Extract(ctx, f, name)
			})
			stop := startReread(t.Context(), e.deps, shortWaits)
			<-started
			stop()
			if s := e.listed(); s != want {
				t.Fatalf("%s: listed %q, want %q", during, s, want)
			}
		}
	}
	if got := imprintOf(e.get(1, a)); got != "Penerbit Contoh|2005|Seri Contoh|2.5" {
		t.Errorf("the first book has %q", got)
	}
	if !strings.Contains(e.log.String(), "finished=false read=1 filled=1 skipped=0") {
		t.Errorf("log:\n%s", e.log)
	}
	extractPDF, e.store.beforeOpen = pdfmeta.Extract, nil
	e.wantCounts(e.reread(t.Context()), 1, 1, 0)
}

// An upload does not wait for the download of an old book, however long that takes.
func TestUploadInterruptsReread(t *testing.T) {
	e := newEnv(t, nil)
	_, key := e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	upload := e.upload("a.pdf", fixture(t, "text-no-metadata.pdf"), "")
	var attempts []string
	downloading := make(chan struct{}, 1)
	e.store.beforeOpen = func(ctx context.Context, k string) error {
		if k != key {
			return nil
		}
		if attempts = append(attempts, e.listed()); len(attempts) <= maxAttempts+1 {
			downloading <- struct{}{}
			<-ctx.Done()
			return ctx.Err()
		}
		return nil
	}
	finished := make(chan *reread)
	go func() { finished <- e.reread(t.Context()) }()
	<-downloading
	if res := decode[uploadResult](e, e.complete(upload)); res.Status != statusCreated {
		t.Errorf("status %s", res.Status)
	}
	for range maxAttempts { // other uploads
		<-downloading
		unlock, err := lockProcessing(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		unlock()
	}
	e.wantCounts(<-finished, 1, 1, 0)
	if attempts[0] != attempts[len(attempts)-1] {
		t.Errorf("interruptions count as attempts: %v", attempts)
	}
}

// Only one PDF at a time takes memory and disk space.
func TestRereadWaitsForUpload(t *testing.T) {
	e := newEnv(t, nil)
	e.oldBook(fixture(t, "tools/calibre-xmp.pdf"))
	unlock, err := lockProcessing(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	released := false
	e.store.beforeOpen = func(context.Context, string) error {
		if !released {
			t.Error("downloaded during an upload")
		}
		return nil
	}
	finished := make(chan *reread)
	go func() { finished <- e.reread(t.Context()) }()
	time.Sleep(50 * time.Millisecond)
	released = true
	unlock()
	e.wantCounts(<-finished, 1, 1, 0)
}

// Migration 0107 lists the books that miss something.
func TestRereadMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "library.db")
	var current *db.DB
	t.Cleanup(func() { _ = current.Close() }) // after the check of newEnvWith
	open := func() *db.DB {
		t.Helper()
		var err error
		if current, err = db.Open(context.Background(), path, slog.New(slog.DiscardHandler)); err != nil {
			t.Fatal(err)
		}
		return current
	}
	e := newEnvWith(t, nil, open())
	e.exec("DROP TABLE pdf_rereads")
	e.exec("DELETE FROM schema_migrations WHERE version = 107")
	want := ""
	for i, set := range []string{
		"publisher = 'P', published_year = 2000, series = 'S', series_index = 1", // complete
		"title = title", "publisher = NULL, series = NULL",
		"published_year = 2000, series = 'S', series_index = 1", "publisher = 'P', series = 'S', series_index = 1",
		"publisher = 'P', published_year = 2000", "publisher = 'P', published_year = 2000, series = 'S'",
	} {
		id, _, _ := e.addBook(fmt.Sprint(i), false)
		e.write(func(ctx context.Context, tx *sql.Tx) error {
			return db.BooksFTS.Update(ctx, tx, id, func() error {
				_, err := tx.ExecContext(ctx, "UPDATE books SET "+set+" WHERE id = ?", id)
				return err
			})
		})
		if i > 0 {
			want += fmt.Sprintf(" %d:0", id)
		}
	}
	if err := e.db.Close(); err != nil {
		t.Fatal(err)
	}
	e.db = open()
	if got := " " + e.listed(); got != want {
		t.Errorf("listed%s, want%s", got, want)
	}
	// New books, and a second start, add nothing.
	e.addBook("Baru", false)
	if err := e.db.Close(); err != nil {
		t.Fatal(err)
	}
	e.db = open()
	if got := " " + e.listed(); got != want {
		t.Errorf("after another start: listed%s, want%s", got, want)
	}
}
