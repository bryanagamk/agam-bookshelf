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
	return errors.Join(expireUploads(ctx, d, now), deleteStrayUploads(ctx, d, now), Purge(ctx, d))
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

// deleteStrayUploads deletes old objects without a session: a presigned URL can
// still be used after its session has ended.
//
// There is no such search among the objects of books. After restoring an old
// backup of the database it would delete the PDFs of all newer books.
func deleteStrayUploads(ctx context.Context, d *app.Deps, now time.Time) error {
	var errs []error
	deleted := 0
	for object, err := range d.Storage.List(ctx, storage.UploadsPrefix) {
		if err != nil {
			errs = append(errs, err)
			break
		}
		if now.Sub(object.LastModified) < uploadLifetime {
			continue
		}
		id := strings.TrimSuffix(strings.TrimPrefix(object.Key, storage.UploadsPrefix), path.Ext(object.Key))
		var active bool
		if err := d.DB.Read().QueryRowContext(context.WithoutCancel(ctx), "SELECT EXISTS (SELECT 1 FROM uploads WHERE id = ?)", id).Scan(&active); err != nil {
			errs = append(errs, err)
			break
		}
		if active {
			continue
		}
		if err := d.Storage.Delete(ctx, object.Key); err != nil {
			errs = append(errs, err)
			continue
		}
		deleted++
	}
	if deleted > 0 {
		d.Logger.InfoContext(ctx, "stray uploads deleted", "count", deleted)
	}
	return errors.Join(errs...)
}
