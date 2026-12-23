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

// The rule for everything that deletes objects: whatever backup of the database is
// restored, the server never deletes a PDF or cover that may belong to a book
// which that backup does not know. The database may also be empty, because the
// name of the replica is wrong, or another server may use the same bucket.
// Leaking space is acceptable, losing files is not. Therefore:
//
//   - Nothing under books/ or covers/ is deleted because it is missing in the
//     database or because an upload session ends.
//   - Every attempt to store a PDF or cover uses a new key. Only the attempt itself
//     deletes that key if it fails, see discard. A key is otherwise deleted only
//     when a book that refers to it is deleted or gets another cover. No key is
//     ever used again after that, so a restored storage_deletions is harmless.
//   - If the server dies between storing the object and saving the book, the
//     object stays forever. A record of it could not be told apart, after a
//     restore, from that of an attempt that succeeded later.
//
// Objects under uploads/ are never the only copy of a book.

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
	return errors.Join(expireUploads(ctx, d, now), deleteStrayUploads(ctx, d, now), purge(ctx, context.WithoutCancel(ctx), d))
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

// deleteStrayUploads deletes old objects under uploads/ without a session: a
// presigned URL can still be used after its session has ended.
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
