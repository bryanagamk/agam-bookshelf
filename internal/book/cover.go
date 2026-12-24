package book

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"mime"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

const (
	// MaxCoverBytes is the size limit of a cover (API contract).
	MaxCoverBytes = 2 << 20

	// maxCoverPixels leaves room above the 600 pixels wide covers of the web
	// client. Decoding takes up to about 24 bytes per pixel, whatever the file size.
	maxCoverPixels = 1_500_000

	// maxCoverScans limits the passes over the image of a progressive JPEG.
	// Usual files have about 10; each one costs time for all pixels.
	maxCoverScans = 100

	coverReadTimeout = time.Minute
)

// ErrInvalidCover means that a file is not a JPEG image that can be shown. Its
// text is a message for the user.
type ErrInvalidCover string

func (e ErrInvalidCover) Error() string { return string(e) }

// decoding lets one cover at a time use the memory for decoding.
var decoding sync.Mutex

// CheckCover returns an ErrInvalidCover unless data is a complete JPEG image of
// reasonable dimensions.
func CheckCover(data []byte) error {
	const damaged = ErrInvalidCover("Cover harus berupa gambar JPEG yang utuh.")
	// Only reads the header.
	c, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || c.Width < 1 || c.Height < 1 {
		return damaged
	}
	if int64(c.Width)*int64(c.Height) > maxCoverPixels {
		return ErrInvalidCover(fmt.Sprintf("Cover terlalu besar: %d × %d piksel. Perkecil sampai lebar 600 piksel.", c.Width, c.Height))
	}
	if bytes.Count(data, []byte{0xFF, 0xDA}) > maxCoverScans { // start of scan
		return damaged
	}
	decoding.Lock()
	defer decoding.Unlock()
	if _, err := jpeg.Decode(bytes.NewReader(data)); err != nil {
		return damaged
	}
	return nil
}

func (h *handlers) replaceCover(w http.ResponseWriter, r *http.Request) {
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	// Do not store anything for a book that does not exist.
	var exists int
	if err := h.DB.Read().QueryRowContext(r.Context(), "SELECT 1 FROM books WHERE id = ?", id).Scan(&exists); err != nil {
		h.writeError(w, r, err)
		return
	}
	data, ok := h.readCover(w, r)
	if !ok {
		return
	}

	key := storage.CoverKey(uuid.NewString())
	user, _ := auth.CurrentUser(r.Context())
	var b Detail
	err := h.Storage.Put(r.Context(), key, bytes.NewReader(data), int64(len(data)))
	if err == nil {
		err = h.DB.Write(r.Context(), func(tx *sql.Tx) (err error) {
			if err := setCover(r.Context(), tx, id, key); err != nil {
				return err
			}
			b, err = Get(r.Context(), tx, user.ID, id)
			return err
		})
	}
	if err != nil {
		h.discard(r.Context(), key)
		h.writeError(w, r, err)
		return
	}
	audit.Log(r.Context(), h.Logger, "replace_cover", "book_id", id)
	h.purge(r.Context())
	httpx.WriteJSON(w, http.StatusOK, b)
}

// setCover returns sql.ErrNoRows if the book does not exist.
func setCover(ctx context.Context, tx *sql.Tx, id int64, key string) error {
	var old string
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(cover_key, '') FROM books WHERE id = ?", id).Scan(&old); err != nil {
		return err
	}
	// No indexed text changes, so this does not need db.BooksFTS.
	if _, err := tx.ExecContext(ctx, "UPDATE books SET cover_key = ?, "+touched+" WHERE id = ?", key, time.Now(), id); err != nil {
		return err
	}
	return DeleteLater(ctx, tx, old)
}

// discard deletes objects that this request stored under new keys, after an error.
// Empty keys are ignored.
func (h *handlers) discard(ctx context.Context, keys ...string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), purgeTimeout)
	defer cancel()
	err := h.DB.Write(ctx, func(tx *sql.Tx) error {
		for _, key := range keys {
			// A commit can report an error although it was saved.
			var used bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM books WHERE storage_key = ?1 OR cover_key = ?1)", key).Scan(&used); err != nil {
				return err
			}
			if used {
				continue
			}
			if err := DeleteLater(ctx, tx, key); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		h.Logger.ErrorContext(ctx, "unused objects are left in the storage", "keys", keys, "err", err)
		return
	}
	h.purgeWithin(ctx)
}

// readCover reads and checks the request body. If it is not acceptable, it
// writes the error response and returns false.
func (h *handlers) readCover(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	if ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || ct != "image/jpeg" {
		httpx.WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type harus image/jpeg.")
		return nil, false
	}
	// The server has no general limit. It is reset after the request.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(coverReadTimeout))
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxCoverBytes))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		httpx.WriteErrorDetails(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Ukuran cover maksimal 2 MB.",
			map[string]int64{"max_bytes": MaxCoverBytes})
		return nil, false
	case err != nil && r.Context().Err() != nil:
		httpx.WriteInternalError(w, r, h.Logger, err) // the client is gone
		return nil, false
	case err != nil: // too slow, cut off or malformed: always the client's fault
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Cover tidak diterima dengan lengkap.")
		return nil, false
	}
	if err := CheckCover(data); err != nil {
		httpx.WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", err.Error())
		return nil, false
	}
	return data, true
}
