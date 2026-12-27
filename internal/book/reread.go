package book

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/pdfmeta"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// Old books are read again once (PRD D49): those that were uploaded before the
// publisher, year and series were taken from the PDF. Migration 0107 lists them in
// pdf_rereads, and a book leaves the list when it has been read or given up.
//
// Every attempt is counted before it starts, because the PDF may kill the server.
// It does not count if it was the server that stopped, an upload that needed the
// turn, or the storage that did not work at all. After any failure all books wait,
// longer each time, and those with the fewest attempts come first. So neither one
// bad file nor a long outage can use up the attempts of the other books.

// rereadWaits are the pauses after failures. Tests make them shorter.
type rereadWaits struct {
	first, longest time.Duration // doubled after every failure in a row
	upload         time.Duration // after an upload took the turn
}

var defaultRereadWaits = rereadWaits{first: time.Minute, longest: time.Hour, upload: 10 * time.Second}

const probeTimeout = 30 * time.Second

// StartReread reads the PDFs of old books in the background, one at a time, until
// none is left. stop ends that and waits for it; call it before closing the
// storage and the database. The next start goes on with the rest.
func StartReread(ctx context.Context, d *app.Deps) (stop func()) {
	return startReread(ctx, d, defaultRereadWaits)
}

func startReread(ctx context.Context, d *app.Deps, waits rereadWaits) (stop func()) {
	if d.Storage == nil { // only in tests
		return func() {}
	}
	ctx, cancel := context.WithCancel(ctx)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		(&reread{handlers: &handlers{Deps: d}, waits: waits}).run(ctx)
	}()
	return func() {
		cancel()
		<-finished
	}
}

type reread struct {
	*handlers
	waits                 rereadWaits
	read, filled, skipped int // since the start of the server
}

// oldBook is a row of pdf_rereads.
type oldBook struct {
	id       int64
	key      string
	attempts int
}

var errUploadWaits = errors.New("an upload is waiting")

func (r *reread) run(ctx context.Context) {
	started := false
	wait := r.waits.first
	for {
		b, left, err := r.next(ctx)
		if err == nil {
			if left > 0 && !started {
				started = true
				r.Logger.InfoContext(ctx, "reading the PDFs of old books again", "books", left)
			}
			if left > 0 && ctx.Err() == nil {
				err = r.readBook(ctx, b)
			}
		}
		switch {
		case err == nil && left == 0 || ctx.Err() != nil:
			if started {
				r.Logger.InfoContext(ctx, "reading the PDFs of old books ended", "finished", ctx.Err() == nil, "read", r.read, "filled", r.filled, "skipped", r.skipped)
			}
			return
		case err == nil:
			wait = r.waits.first
		case errors.Is(err, errUploadWaits):
			sleep(ctx, r.waits.upload)
		default:
			r.Logger.WarnContext(ctx, "the PDF of an old book was not read, trying again later", "book_id", b.id, "wait", wait.String(), "err", err)
			sleep(ctx, wait)
			wait = min(2*wait, r.waits.longest)
		}
	}
}

func sleep(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

// next returns the book to read now, and how many are left including this one.
// Like cleanUp, it does not interrupt short database queries.
func (r *reread) next(ctx context.Context) (b oldBook, left int, err error) {
	err = r.DB.Read().QueryRowContext(context.WithoutCancel(ctx), `SELECT r.book_id, b.storage_key, r.attempts, count(*) OVER ()
		FROM pdf_rereads r JOIN books b ON b.id = r.book_id ORDER BY r.attempts, r.book_id LIMIT 1`).Scan(&b.id, &b.key, &b.attempts, &left)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return b, left, err
}

// readBook returns nil if the book has left the list, and otherwise why it is
// still there or, after the last attempt, why it was given up.
func (r *reread) readBook(ctx context.Context, b oldBook) error {
	if b.attempts >= maxAttempts {
		return r.skip(ctx, b, errors.New("the server stopped during each attempt"))
	}
	err := r.attempt(ctx, b)
	var refused *refusal
	switch {
	case err == nil:
		return nil
	case errors.Is(err, sql.ErrNoRows): // the book was deleted meanwhile
		return nil
	case errors.As(err, &refused), errors.Is(err, pdfmeta.ErrInvalidPDF), errors.Is(err, pdfmeta.ErrPasswordRequired), errors.Is(err, pdfmeta.ErrTooComplex):
		return r.skip(ctx, b, err)
	case ctx.Err() != nil, errors.Is(err, errUploadWaits), errors.Is(err, errDownload) && !r.storageWorks(ctx):
		return errors.Join(err, r.setAttempts(ctx, b.id, b.attempts))
	case b.attempts+1 >= maxAttempts:
		return errors.Join(err, r.skip(ctx, b, err)) // waits too: the next book may fail for the same reason
	}
	return err
}

// errDownload marks failures before the PDF was parsed.
var errDownload = errors.New("download")

func (r *reread) attempt(ctx context.Context, b oldBook) error {
	unlock, err := lockProcessing(ctx)
	if err != nil {
		return err
	}
	defer unlock()
	if err := r.setAttempts(ctx, b.id, b.attempts+1); err != nil {
		return err
	}
	f, err := r.downloadUnlessUpload(ctx, b.key)
	if err != nil {
		return err
	}
	defer f.close()
	// Not interrupted by an upload: this has a time limit of its own.
	meta, err := extractPDF(ctx, f, "")
	if err != nil {
		return err
	}
	fields, err := r.fill(context.WithoutCancel(ctx), b.id, meta)
	if err != nil {
		return err
	}
	r.read++
	if len(fields) > 0 {
		r.filled++
		r.Logger.InfoContext(ctx, "an old book has more info from its PDF", "book_id", b.id, "fields", fields)
	}
	return nil
}

// downloadUnlessUpload is download, but gives up as soon as somebody else waits in
// lockProcessing.
func (r *reread) downloadUnlessUpload(ctx context.Context, key string) (tempFile, error) {
	ctx, cancelTimeout := context.WithTimeoutCause(ctx, processTimeout, errors.New("it took too long"))
	defer cancelTimeout()
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	go func() {
		select {
		case <-yield:
			cancel(errUploadWaits)
		case <-ctx.Done():
		}
	}()
	f, _, err := r.download(ctx, key)
	if err == nil {
		return f, nil
	}
	if cause := context.Cause(ctx); cause != nil {
		err = cause
	}
	var refused *refusal
	if errors.As(err, &refused) {
		return f, err
	}
	return f, fmt.Errorf("%w: %w", errDownload, err)
}

// storageWorks tells whether a failed download is about that one object. The answer
// that some other object does not exist needs the right bucket and credentials.
func (r *reread) storageWorks(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	object, err := r.Storage.Open(ctx, storage.BookKey(uuid.NewString()), storage.Range{})
	if err == nil {
		_ = object.Body.Close()
	}
	return err == nil || errors.Is(err, storage.ErrNotFound)
}

// setAttempts returns sql.ErrNoRows if the book is no longer listed.
func (r *reread) setAttempts(ctx context.Context, id int64, n int) error {
	ctx = context.WithoutCancel(ctx)
	return r.DB.Write(ctx, func(tx *sql.Tx) error {
		return changeOne(ctx, tx, "UPDATE pdf_rereads SET attempts = ? WHERE book_id = ?", n, id)
	})
}

func (r *reread) skip(ctx context.Context, b oldBook, reason error) error {
	ctx = context.WithoutCancel(ctx)
	err := r.DB.Write(ctx, func(tx *sql.Tx) error {
		return changeOne(ctx, tx, "DELETE FROM pdf_rereads WHERE book_id = ?", b.id)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err == nil {
		r.skipped++
		r.Logger.WarnContext(ctx, "the PDF of an old book cannot be read, the book stays as it is", "book_id", b.id, "err", reason)
	}
	return err
}

func changeOne(ctx context.Context, tx *sql.Tx, query string, args ...any) error {
	res, err := tx.ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		err = sql.ErrNoRows
	}
	return err
}

// fill saves what the book does not have yet, takes it off the list and returns the
// names of the changed fields. What is missing is decided here, inside the
// transaction: somebody may have edited the book while its PDF was read.
func (r *reread) fill(ctx context.Context, id int64, meta pdfmeta.Metadata) (fields []string, err error) {
	err = r.DB.Write(ctx, func(tx *sql.Tx) error {
		if err := changeOne(ctx, tx, "DELETE FROM pdf_rereads WHERE book_id = ?", id); err != nil {
			return err
		}
		var u update
		if u, fields, err = missingInfo(ctx, tx, id, meta); err != nil || len(fields) == 0 {
			return err
		}
		if invalid := u.clean(); len(invalid) > 0 {
			return fmt.Errorf("unusable metadata: %v", map[string]string(invalid))
		}
		// This also changes updated_at, which search cursors rely on: the series is
		// part of the index.
		return db.BooksFTS.Update(ctx, tx, id, func() error { return u.apply(ctx, tx, id) })
	})
	return fields, err
}

func missingInfo(ctx context.Context, tx *sql.Tx, id int64, meta pdfmeta.Metadata) (u update, fields []string, err error) {
	var publisher, series string
	var year sql.NullInt64
	var index sql.NullFloat64
	err = tx.QueryRowContext(ctx, "SELECT coalesce(publisher, ''), published_year, coalesce(series, ''), series_index FROM books WHERE id = ?", id).
		Scan(&publisher, &year, &series, &index)
	if err != nil {
		return u, nil, err
	}
	pdf := imprint(meta)
	if publisher == "" && *pdf.Publisher != "" {
		u.Publisher = pdf.Publisher
		fields = append(fields, "publisher")
	}
	if !year.Valid && pdf.PublishedYear.value != nil {
		u.PublishedYear = pdf.PublishedYear
		fields = append(fields, "published_year")
	}
	name := *pdf.Series.value
	if series == "" && name != "" {
		u.Series = pdf.Series
		fields = append(fields, "series")
	}
	// The number belongs to the series of the PDF, not to one that a user chose.
	if !index.Valid && pdf.SeriesIndex.value != nil && (series == "" || strings.EqualFold(series, name)) {
		u.SeriesIndex = pdf.SeriesIndex
		fields = append(fields, "series_index")
	}
	return u, fields, nil
}
