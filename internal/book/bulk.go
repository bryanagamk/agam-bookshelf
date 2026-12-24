package book

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// Limits of BookIds in api/components/schemas/books.yaml.
const (
	maxSelected       = 1000
	maxSelectionBytes = 64 << 10
)

// selection is the schema BookSelection of the API contract.
type selection struct {
	IDs []int64 `json:"ids"`
}

func (s selection) check() invalidFields {
	if len(s.IDs) == 0 || len(s.IDs) > maxSelected {
		return invalidFields{"ids": "harus berisi 1 sampai " + strconv.Itoa(maxSelected) + " buku"}
	}
	for _, id := range s.IDs {
		if id < 1 {
			return invalidFields{"ids": "berisi id yang tidak valid"}
		}
	}
	return nil
}

// json is the ids for json_each.
func (s selection) json() (string, error) {
	b, err := json.Marshal(s.IDs)
	return string(b), err
}

// BooksChanged is the schema BooksChanged of the API contract.
type BooksChanged struct {
	Count int `json:"changed_count"`
}

func (h *handlers) updateMany(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs             []int64 `json:"ids"`
		DownloadAllowed *bool   `json:"download_allowed"`
	}
	if !httpx.DecodeJSON(w, r, maxSelectionBytes, &body) {
		return
	}
	books := selection{body.IDs}
	invalid := books.check()
	if body.DownloadAllowed == nil {
		if invalid == nil {
			invalid = invalidFields{}
		}
		invalid["download_allowed"] = "harus diisi"
	}
	if len(invalid) > 0 {
		h.writeError(w, r, invalid)
		return
	}
	var changed []int64
	err := h.DB.Write(r.Context(), func(tx *sql.Tx) (err error) {
		changed, err = allowDownload(r.Context(), tx, books, *body.DownloadAllowed)
		return err
	})
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	for _, id := range changed {
		audit.Log(r.Context(), h.Logger, "update_book", "book_id", id, "fields", []string{"download_allowed"})
	}
	httpx.WriteJSON(w, http.StatusOK, BooksChanged{len(changed)})
}

// allowDownload returns the ids of the books that were not so before. No indexed
// text changes, so books_fts stays as it is.
func allowDownload(ctx context.Context, tx *sql.Tx, books selection, allowed bool) (changed []int64, err error) {
	ids, err := books.json()
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "UPDATE books SET download_allowed = ?, "+touched+
		" WHERE id IN (SELECT value FROM json_each(?)) AND download_allowed <> ? RETURNING id", allowed, time.Now(), ids, allowed)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		changed = append(changed, id)
	}
	return changed, rows.Err()
}

// decodeSelection writes the error itself.
func (h *handlers) decodeSelection(w http.ResponseWriter, r *http.Request) (books selection, ok bool) {
	if !httpx.DecodeJSON(w, r, maxSelectionBytes, &books) {
		return books, false
	}
	if invalid := books.check(); invalid != nil {
		h.writeError(w, r, invalid)
		return books, false
	}
	return books, true
}

// deleteMany is delete for many books in one transaction. If there are many files,
// the last ones are deleted from the storage later, see cleanUp.
func (h *handlers) deleteMany(w http.ResponseWriter, r *http.Request) {
	books, ok := h.decodeSelection(w, r)
	if !ok {
		return
	}
	var deleted []int64
	err := h.DB.Write(r.Context(), func(tx *sql.Tx) error {
		for _, id := range books.IDs {
			err := deleteBook(r.Context(), tx, id)
			if errors.Is(err, sql.ErrNoRows) { // deleted by someone else, or listed twice
				continue
			}
			if err != nil {
				return err
			}
			deleted = append(deleted, id)
		}
		return nil
	})
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	for _, id := range deleted {
		audit.Log(r.Context(), h.Logger, "delete_book", "book_id", id)
	}
	h.purge(r.Context())
	httpx.WriteJSON(w, http.StatusOK, BooksChanged{len(deleted)})
}

// ManyImpact is the schema BooksDeleteImpact of the API contract.
type ManyImpact struct {
	BookCount         int64 `json:"book_count"`
	AnnotationCount   int64 `json:"annotation_count"`
	ReviewCount       int64 `json:"review_count"`
	AffectedUserCount int64 `json:"affected_user_count"`
	ShelfCount        int64 `json:"shelf_count"`
}

func (h *handlers) deleteManyImpact(w http.ResponseWriter, r *http.Request) {
	books, ok := h.decodeSelection(w, r)
	if !ok {
		return
	}
	ids, err := books.json()
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	var i ManyImpact
	err = h.DB.Read().QueryRowContext(r.Context(), `WITH ids AS (SELECT DISTINCT value AS id FROM json_each(?))
		SELECT (SELECT count(*) FROM books WHERE id IN ids),
			(SELECT count(*) FROM bookmarks WHERE book_id IN ids) + (SELECT count(*) FROM highlights WHERE book_id IN ids) +
				(SELECT count(*) FROM notes WHERE book_id IN ids),
			(SELECT count(*) FROM reviews WHERE book_id IN ids),
			(SELECT count(*) FROM (SELECT user_id FROM bookmarks WHERE book_id IN ids UNION SELECT user_id FROM highlights WHERE book_id IN ids
				UNION SELECT user_id FROM notes WHERE book_id IN ids UNION SELECT user_id FROM reading_progress WHERE book_id IN ids
				UNION SELECT user_id FROM reviews WHERE book_id IN ids)),
			(SELECT count(DISTINCT shelf_id) FROM shelf_books WHERE book_id IN ids)`, ids).
		Scan(&i.BookCount, &i.AnnotationCount, &i.ReviewCount, &i.AffectedUserCount, &i.ShelfCount)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, i)
}
