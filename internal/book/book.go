// Package book serves single books: upload, details, files, metadata, cover,
// deletion and Fetch Info. Lists of books are in internal/catalog.
package book

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// Register adds the routes. All users may read books. Admins change all of them,
// contributors those that they uploaded.
func Register(r chi.Router, d *app.Deps) {
	var client enrich.Client
	if d.Config != nil {
		client.GoogleAPIKey = d.Config.GoogleBooksAPIKey
	}
	register(r, d, &client)
}

func register(r chi.Router, d *app.Deps, client *enrich.Client) {
	h := &handlers{d, client}
	reader := r.With(auth.RequireRole(auth.RoleReader))
	reader.Get("/books/{bookId}", h.get)
	reader.Get("/books/{bookId}/file", h.file)
	reader.Get("/books/{bookId}/cover", h.cover)

	admin := r.With(auth.RequireRole(auth.RoleAdmin))
	admin.Patch("/books", h.updateMany)
	admin.Post("/books/delete", h.deleteMany)
	admin.Post("/books/delete-impact", h.deleteManyImpact)

	contributor := r.With(auth.RequireRole(auth.RoleContributor))
	editor := contributor.With(h.requireEditor)
	editor.Patch("/books/{bookId}", h.update)
	editor.Delete("/books/{bookId}", h.delete)
	editor.Get("/books/{bookId}/delete-impact", h.deleteImpact)
	editor.Put("/books/{bookId}/cover", h.replaceCover)
	editor.Get("/books/{bookId}/enrich", h.enrich)

	uploads := contributor.With(newRateLimiter(uploadsPerMin, time.Minute).middleware)
	uploads.Post("/uploads", h.createUpload)
	uploads.Post("/uploads/{uploadId}/complete", h.completeUpload)
}

// requireEditor answers 403 to contributors who did not upload the book in the
// path, or 404 if they cannot see it. The uploader of a book never changes to somebody else, so this need not
// be checked again in the transaction that changes the book.
func (h *handlers) requireEditor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, _ := auth.CurrentUser(r.Context()) // checked by RequireRole
		if !user.IsAdmin() {
			id, ok := bookID(w, r)
			if !ok {
				return
			}
			var uploader sql.NullInt64
			if err := h.DB.Read().QueryRowContext(r.Context(), "SELECT uploaded_by FROM books b WHERE b.id = ? AND "+access.Visible(access.Viewer(user.ID), "b.id"), id).Scan(&uploader); err != nil {
				h.writeError(w, r, err)
				return
			}
			if !uploader.Valid || uploader.Int64 != user.ID {
				httpx.WriteError(w, http.StatusForbidden, "forbidden", "Anda hanya bisa mengelola buku yang Anda unggah.")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

type handlers struct {
	*app.Deps
	enrichClient *enrich.Client
}

// Detail is the schema BookDetail of the API contract.
type Detail struct {
	catalog.Book
	Description        string           `json:"description"`
	ISBN               string           `json:"isbn"`
	Publisher          string           `json:"publisher"`
	FileSizeBytes      int64            `json:"file_size_bytes"`
	FileSHA256         string           `json:"file_sha256"`
	MyAnnotationCounts AnnotationCounts `json:"my_annotation_counts"`
	MyShelfIDs         []int64          `json:"my_shelf_ids"`
	// CanEdit tells whether requireEditor lets the user change the book.
	CanEdit bool `json:"can_edit"`
	// Uploader is nil if nobody was recorded or the account was deleted.
	Uploader *Uploader `json:"uploader"`
}

// Uploader is what everybody who sees a book may know about who uploaded it (PRD D56).
type Uploader struct {
	DisplayName string `json:"display_name"`
	IsYou       bool   `json:"is_you"`
}

// AnnotationCounts counts the annotations of one user on a book.
type AnnotationCounts struct {
	Bookmarks  int64 `json:"bookmarks"`
	Highlights int64 `json:"highlights"`
	Notes      int64 `json:"notes"`
}

// Get returns a book as the user sees it, or sql.ErrNoRows. Run it in a
// transaction, so that its queries see the same data.
func Get(ctx context.Context, tx db.Queryer, userID, id int64) (Detail, error) {
	cards, err := catalog.Books(ctx, tx, access.Viewer(userID), userID, []int64{id})
	if err != nil {
		return Detail{}, err
	}
	if len(cards) == 0 {
		return Detail{}, sql.ErrNoRows
	}
	b := Detail{Book: cards[0], MyShelfIDs: []int64{}}
	var uploader sql.NullString
	var isYou bool
	err = tx.QueryRowContext(ctx, `SELECT coalesce(description, ''), coalesce(isbn, ''), coalesce(publisher, ''), file_size_bytes, file_sha256,
			(SELECT count(*) FROM bookmarks WHERE user_id = ?1 AND book_id = ?2),
			(SELECT count(*) FROM highlights WHERE user_id = ?1 AND book_id = ?2),
			(SELECT count(*) FROM notes WHERE user_id = ?1 AND book_id = ?2),
			EXISTS (SELECT 1 FROM users u WHERE u.id = ?1 AND (u.role = 'admin' OR u.role = 'contributor' AND u.id = books.uploaded_by)),
			up.display_name, up.id IS ?1
		FROM books LEFT JOIN users up ON up.id = books.uploaded_by WHERE books.id = ?2`, userID, id).
		Scan(&b.Description, &b.ISBN, &b.Publisher, &b.FileSizeBytes, &b.FileSHA256,
			&b.MyAnnotationCounts.Bookmarks, &b.MyAnnotationCounts.Highlights, &b.MyAnnotationCounts.Notes, &b.CanEdit,
			&uploader, &isYou)
	if err != nil {
		return Detail{}, err
	}
	if uploader.Valid {
		b.Uploader = &Uploader{uploader.String, isYou}
	}
	rows, err := tx.QueryContext(ctx, `SELECT s.id FROM shelves s JOIN shelf_books sb ON sb.shelf_id = s.id
		WHERE s.user_id = ? AND sb.book_id = ? ORDER BY s.id`, userID, id)
	if err != nil {
		return Detail{}, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var shelf int64
		if err := rows.Scan(&shelf); err != nil {
			return Detail{}, err
		}
		b.MyShelfIDs = append(b.MyShelfIDs, shelf)
	}
	return b, rows.Err()
}

func (h *handlers) get(w http.ResponseWriter, r *http.Request) {
	var b Detail
	h.answer(w, r, &b, func(ctx context.Context, userID, id int64) error {
		return h.DB.View(ctx, func(tx *sql.Tx) (err error) {
			b, err = Get(ctx, tx, userID, id)
			return err
		})
	})
}

// answer runs fn for the book in the path and writes result, or the error of fn.
func (h *handlers) answer(w http.ResponseWriter, r *http.Request, result any, fn func(ctx context.Context, userID, id int64) error) {
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	user, _ := auth.CurrentUser(r.Context()) // checked by RequireRole
	if err := fn(r.Context(), user.ID, id); err != nil {
		h.writeError(w, r, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, result)
}

// bookID reads the id in the path. If it is not an id it answers 404.
func bookID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "bookId"), 10, 64)
	if err != nil || id < 1 {
		writeNotFound(w)
		return 0, false
	}
	return id, true
}

func (h *handlers) writeError(w http.ResponseWriter, r *http.Request, err error) {
	var invalid invalidFields
	switch {
	case errors.Is(err, sql.ErrNoRows):
		writeNotFound(w)
	case errors.As(err, &invalid):
		httpx.WriteValidationError(w, invalid)
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}

func writeNotFound(w http.ResponseWriter) {
	httpx.WriteError(w, http.StatusNotFound, "not_found", "Buku tidak ditemukan.")
}

// invalidFields has a message for each invalid field.
type invalidFields map[string]string

func (invalidFields) Error() string { return "invalid fields" }
