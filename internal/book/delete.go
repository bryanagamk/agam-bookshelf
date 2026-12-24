package book

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// Impact is the schema DeleteImpact of the API contract.
type Impact struct {
	BookID            int64 `json:"book_id"`
	AnnotationCount   int64 `json:"annotation_count"`
	BookmarkCount     int64 `json:"bookmark_count"`
	HighlightCount    int64 `json:"highlight_count"`
	NoteCount         int64 `json:"note_count"`
	ReviewCount       int64 `json:"review_count"`
	AffectedUserCount int64 `json:"affected_user_count"`
	ShelfCount        int64 `json:"shelf_count"`
}

func (h *handlers) deleteImpact(w http.ResponseWriter, r *http.Request) {
	var i Impact
	h.answer(w, r, &i, func(ctx context.Context, _, id int64) error {
		err := h.DB.Read().QueryRowContext(ctx, `SELECT id,
				(SELECT count(*) FROM bookmarks WHERE book_id = ?1),
				(SELECT count(*) FROM highlights WHERE book_id = ?1),
				(SELECT count(*) FROM notes WHERE book_id = ?1),
				(SELECT count(*) FROM reviews WHERE book_id = ?1),
				(SELECT count(*) FROM (SELECT user_id FROM bookmarks WHERE book_id = ?1 UNION SELECT user_id FROM highlights WHERE book_id = ?1
					UNION SELECT user_id FROM notes WHERE book_id = ?1 UNION SELECT user_id FROM reading_progress WHERE book_id = ?1
					UNION SELECT user_id FROM reviews WHERE book_id = ?1)),
				(SELECT count(*) FROM shelf_books WHERE book_id = ?1)
			FROM books WHERE id = ?1`, id).
			Scan(&i.BookID, &i.BookmarkCount, &i.HighlightCount, &i.NoteCount, &i.ReviewCount, &i.AffectedUserCount, &i.ShelfCount)
		i.AnnotationCount = i.BookmarkCount + i.HighlightCount + i.NoteCount
		return err
	})
}

// delete removes the book from the database first: if the storage fails, a file
// without a book is left for a later try, never a book without its file.
func (h *handlers) delete(w http.ResponseWriter, r *http.Request) {
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	err := h.DB.Write(r.Context(), func(tx *sql.Tx) error { return deleteBook(r.Context(), tx, id) })
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	audit.Log(r.Context(), h.Logger, "delete_book", "book_id", id)
	h.purge(r.Context())
	w.WriteHeader(http.StatusNoContent)
}

func deleteBook(ctx context.Context, tx *sql.Tx, id int64) error {
	var pdf, cover string
	if err := tx.QueryRowContext(ctx, "SELECT storage_key, coalesce(cover_key, '') FROM books WHERE id = ?", id).Scan(&pdf, &cover); err != nil {
		return err
	}
	names := map[nameTable][]int64{}
	for _, t := range []nameTable{authors, tags} {
		ids, err := t.linked(ctx, tx, id)
		if err != nil {
			return err
		}
		names[t] = ids
	}
	if err := db.DeleteBook(ctx, tx, id); err != nil {
		return err
	}
	for t, ids := range names {
		if err := t.deleteUnused(ctx, tx, ids); err != nil {
			return err
		}
	}
	return DeleteLater(ctx, tx, pdf, cover)
}

// DeleteLater records objects that the transaction removes the last reference
// to. Call Purge after the commit. Empty keys are ignored.
func DeleteLater(ctx context.Context, tx *sql.Tx, keys ...string) error {
	for _, key := range keys {
		if key == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO storage_deletions (key) VALUES (?) ON CONFLICT DO NOTHING", key); err != nil {
			return err
		}
	}
	return nil
}

const (
	purgeBatch   = 100
	purgeTimeout = 5 * time.Second // below the time for a graceful shutdown
)

// purge runs Purge after a change that is already saved. The client may
// disconnect meanwhile, and a failure is not its problem.
func (h *handlers) purge(ctx context.Context) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), purgeTimeout)
	defer cancel()
	h.purgeWithin(ctx)
}

// purgeWithin is purge with the time limit of ctx.
func (h *handlers) purgeWithin(ctx context.Context) {
	if err := Purge(ctx, h.Deps); err != nil {
		h.Logger.ErrorContext(ctx, "objects could not be deleted, they are tried again later", "err", err)
	}
}

// Purge deletes the objects recorded by DeleteLater, latest first, including
// those left by earlier failures. It may be called at any time.
func Purge(ctx context.Context, d *app.Deps) error { return purge(ctx, ctx, d) }

// purge is Purge with a separate context for the database.
func purge(ctx, dbCtx context.Context, d *app.Deps) error {
	for {
		keys, err := pendingDeletions(dbCtx, d.DB)
		if err != nil {
			return err
		}
		if err := purgeKeys(ctx, dbCtx, d, keys); err != nil || len(keys) < purgeBatch {
			return err
		}
	}
}

func purgeKeys(ctx, dbCtx context.Context, d *app.Deps, keys []string) error {
	var errs []error
	for _, key := range keys {
		if ctx.Err() != nil {
			errs = append(errs, ctx.Err())
			break
		}
		err := d.Storage.Delete(ctx, key)
		if errors.Is(err, storage.ErrInvalidKey) { // no such object can exist
			d.Logger.WarnContext(ctx, "invalid storage key", "key", key)
			err = nil
		}
		if err == nil {
			err = d.DB.Write(dbCtx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(dbCtx, "DELETE FROM storage_deletions WHERE key = ?", key)
				return err
			})
		}
		if err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func pendingDeletions(ctx context.Context, d *db.DB) (keys []string, err error) {
	rows, err := d.Read().QueryContext(ctx, "SELECT key FROM storage_deletions ORDER BY rowid DESC LIMIT ?", purgeBatch)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}
