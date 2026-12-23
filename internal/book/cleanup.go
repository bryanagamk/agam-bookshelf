package book

import (
	"context"
	"database/sql"
	"errors"
	"path"
	"strings"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

const cleanupInterval = time.Hour

// StartCleanup removes the remains of abandoned uploads and of failed deletions
// from the storage, now and then regularly. stop ends that and waits for it; call
// it before closing the storage and the database.
func StartCleanup(ctx context.Context, d *app.Deps) (stop func()) {
	if d.Storage == nil { // only in tests
		return func() {}
	}
	ctx, cancel := context.WithCancel(ctx)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		ticker := time.NewTicker(cleanupInterval)
		defer ticker.Stop()
		for {
			if err := cleanUp(ctx, d, time.Now()); err != nil && ctx.Err() == nil {
				d.Logger.ErrorContext(ctx, "cleaning up the storage failed, it is tried again later", "err", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return func() {
		cancel()
		<-finished
	}
}

// cleanUp does all steps even if one fails. Cancelling ctx interrupts requests to
// the storage, but not the short database queries: the database could then not
// always remove its WAL file when it closes.
func cleanUp(ctx context.Context, d *app.Deps, now time.Time) error {
	return errors.Join(expireUploads(ctx, d, now), deleteStrays(ctx, d, now, strayUpload), deleteStrays(ctx, d, now, strayCover), purge(ctx, context.WithoutCancel(ctx), d))
}

// expireUploads ends the sessions that were not completed in time.
func expireUploads(ctx context.Context, d *app.Deps, now time.Time) error {
	unlock, err := lockProcessing(ctx)
	if err != nil {
		return err
	}
	defer unlock()
	ctx = context.WithoutCancel(ctx)
	return d.DB.Write(ctx, func(tx *sql.Tx) error {
		ids, err := expiredUploads(ctx, tx, now)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := endUpload(ctx, tx, id); err != nil {
				return err
			}
		}
		if len(ids) > 0 {
			d.Logger.InfoContext(ctx, "uploads expired", "count", len(ids))
		}
		return nil
	})
}

func expiredUploads(ctx context.Context, tx *sql.Tx, now time.Time) (ids []string, err error) {
	rows, err := tx.QueryContext(ctx, "SELECT id FROM uploads WHERE expires_at <= ?", now)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// strayObjects finds objects that nothing refers to.
type strayObjects struct {
	prefix string
	inUse  string // query with the key (?1) and the UUID in it (?2)
}

var (
	// A presigned URL can still be used after its session has ended.
	strayUpload = strayObjects{storage.UploadsPrefix, "SELECT EXISTS (SELECT 1 FROM uploads WHERE id = ?2)"}
	// replaceCover stores the object first. If the server dies before the book
	// refers to it, not even storage_deletions knows about it.
	strayCover = strayObjects{storage.CoversPrefix, "SELECT EXISTS (SELECT 1 FROM books WHERE cover_key = ?1) OR EXISTS (SELECT 1 FROM uploads WHERE id = ?2)"}
)

// deleteStrays deletes such objects once they are old. Younger ones may belong to
// a request in progress.
//
// Do not do this with the PDFs of books: after restoring an old backup of the
// database it would delete those of all newer books. completeUpload does not
// lose track of them. A cover can be made again from the PDF.
func deleteStrays(ctx context.Context, d *app.Deps, now time.Time, kind strayObjects) error {
	var errs []error
	deleted := 0
	for object, err := range d.Storage.List(ctx, kind.prefix) {
		if err != nil {
			errs = append(errs, err)
			break
		}
		if now.Sub(object.LastModified) < uploadLifetime {
			continue
		}
		id := strings.TrimSuffix(strings.TrimPrefix(object.Key, kind.prefix), path.Ext(object.Key))
		var used bool
		if err := d.DB.Read().QueryRowContext(context.WithoutCancel(ctx), kind.inUse, object.Key, id).Scan(&used); err != nil {
			errs = append(errs, err)
			break
		}
		if used {
			continue
		}
		if err := d.Storage.Delete(ctx, object.Key); err != nil {
			errs = append(errs, err)
			continue
		}
		deleted++
	}
	if deleted > 0 {
		d.Logger.InfoContext(ctx, "stray objects deleted", "prefix", kind.prefix, "count", deleted)
	}
	return errors.Join(errs...)
}
