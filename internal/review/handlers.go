package review

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const (
	defaultLimit = 24
	maxLimit     = 100
	// maxBody has room for a comment of which every character is written as two
	// \u escapes (24 KB).
	maxBody = 32 << 10
)

type handlers struct{ *app.Deps }

// Register adds the routes of this package below /api.
func Register(r chi.Router, d *app.Deps) {
	h := handlers{d}
	r = r.With(auth.RequireRole(auth.RoleReader))
	r.Get("/books/{bookId}/reviews", h.list)
	r.Put("/books/{bookId}/reviews/mine", h.save)
	r.Delete("/reviews/{reviewId}", h.remove)
}

func (h handlers) list(w http.ResponseWriter, r *http.Request) {
	limit := defaultLimit
	query := r.URL.Query()
	if s := query.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if errors.Is(err, strconv.ErrSyntax) {
			httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Parameter limit harus berupa angka.")
			return
		}
		if err != nil || n < 1 || n > maxLimit {
			httpx.WriteValidationError(w, map[string]string{"limit": fmt.Sprintf("harus antara 1 dan %d", maxLimit)})
			return
		}
		limit = n
	}
	var p Page
	err := h.DB.View(r.Context(), checked(r.Context(), func(tx *sql.Tx) (err error) {
		p, err = load(r.Context(), tx, userID(r), pathID(r, "bookId"), query.Get("cursor"), limit)
		return err
	}))
	h.respond(w, r, err, http.StatusOK, p)
}

func (h handlers) save(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Rating  *int64 `json:"rating"`
		Comment string `json:"comment"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	switch {
	case body.Rating == nil:
		invalid["rating"] = "wajib diisi"
	case *body.Rating < 1 || *body.Rating > maxRating:
		invalid["rating"] = fmt.Sprintf("harus antara 1 dan %d", maxRating)
	}
	comment := cleanComment(body.Comment)
	if utf8.RuneCountInString(comment) > maxComment {
		invalid["comment"] = fmt.Sprintf("maksimal %d karakter", maxComment)
	}
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	var saved Review
	status := http.StatusOK
	err := h.DB.Write(r.Context(), checked(r.Context(), func(tx *sql.Tx) (err error) {
		var created bool
		if saved, created, err = save(r.Context(), tx, userID(r), pathID(r, "bookId"), *body.Rating, comment); created {
			status = http.StatusCreated
		}
		return err
	}))
	h.respond(w, r, err, status, saved)
}

func (h handlers) remove(w http.ResponseWriter, r *http.Request) {
	var removed Review
	err := h.DB.Write(r.Context(), checked(r.Context(), func(tx *sql.Tx) (err error) {
		removed, err = remove(r.Context(), tx, userID(r), pathID(r, "reviewId"))
		return err
	}))
	// Moderation is logged like that of public annotations, without the text.
	if err == nil && removed.Owner.ID != userID(r) {
		audit.Log(r.Context(), h.Logger, "delete_review", "owner_id", removed.Owner.ID, "book_id", removed.BookID, "review_id", removed.ID)
	}
	h.respond(w, r, err, http.StatusNoContent, nil)
}

func userID(r *http.Request) int64 {
	u, _ := auth.CurrentUser(r.Context()) // the routes require a user
	return u.ID
}

// pathID returns 0, which no row has, if the parameter is not an id.
func pathID(r *http.Request, param string) int64 {
	id, err := strconv.ParseInt(chi.URLParam(r, param), 10, 64)
	if err != nil {
		return 0
	}
	return id
}

// checked runs fn only if the current user still exists.
func checked(ctx context.Context, fn func(tx *sql.Tx) error) func(tx *sql.Tx) error {
	return func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		return fn(tx)
	}
}

// respond writes v, or the error response if err is not nil.
func (h handlers) respond(w http.ResponseWriter, r *http.Request, err error, status int, v any) {
	switch {
	case err == nil && v == nil:
		w.WriteHeader(status)
	case err == nil:
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteJSON(w, status, v)
	case errors.Is(err, auth.ErrNoUser):
		auth.WriteUnauthorized(w)
	case errors.Is(err, sql.ErrNoRows):
		httpx.WriteError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan.")
	case errors.Is(err, errForbidden):
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses untuk tindakan ini.")
	case errors.Is(err, errCursor):
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Cursor tidak valid untuk buku ini. Muat ulang dari halaman pertama.")
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}
