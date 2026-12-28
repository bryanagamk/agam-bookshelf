package progress

import (
	"database/sql"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const maxBody = 4 << 10

type handlers struct {
	*app.Deps
	now func() time.Time
}

// Register adds the routes of this package below /api.
func Register(r chi.Router, d *app.Deps) { register(r, handlers{d, time.Now}) }

func register(r chi.Router, h handlers) {
	const path = "/books/{bookId}/progress"
	r = r.With(auth.RequireRole(auth.RoleReader))
	r.Get(path, h.get)
	r.Put(path, h.put)
	r.Post(path, h.beacon)
}

func (h handlers) get(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	p, _, err := get(r.Context(), h.DB.Read(), u.ID, id)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, p)
}

func (h handlers) put(w http.ResponseWriter, r *http.Request) {
	p, applied, ok := h.save(w, r)
	if !ok {
		return
	}
	writeJSON(w, struct {
		Progress
		Applied bool `json:"applied"`
	}{p, applied})
}

// beacon is put for navigator.sendBeacon(url, string), which can only send
// text/plain.
func (h handlers) beacon(w http.ResponseWriter, r *http.Request) {
	if ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err == nil && ct == "text/plain" {
		// Any website can send text/plain without a CORS preflight, and
		// SameSite=Lax does not stop those on a subdomain of our own domain. Unlike
		// the check for all requests (internal/server), a missing Origin is refused too.
		if r.Header.Get("Origin") != h.Config.AppBaseURL {
			httpx.WriteError(w, http.StatusForbidden, "origin_mismatch", "Origin permintaan tidak diizinkan.")
			return
		}
		r.Header.Set("Content-Type", "application/json") // for DecodeJSON
	}
	if _, _, ok := h.save(w, r); ok {
		w.WriteHeader(http.StatusNoContent)
	}
}

// save stores the ProgressUpdate in the body. If ok is false it has already
// written the error response.
func (h handlers) save(w http.ResponseWriter, r *http.Request) (p Progress, applied, ok bool) {
	u, _ := auth.CurrentUser(r.Context())
	id, ok := bookID(w, r)
	if !ok {
		return p, false, false
	}
	var body body
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return p, false, false
	}
	up, invalid := body.validate()
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return p, false, false
	}
	p, applied, err := save(r.Context(), h.DB, h.Logger, u.ID, id, up, h.now())
	if err != nil {
		h.fail(w, r, err)
		return p, false, false
	}
	return p, applied, true
}

type body struct {
	Page            *int64   `json:"page"`
	Percentage      *float64 `json:"percentage"`
	Status          *Status  `json:"status"`
	ClientUpdatedAt *string  `json:"client_updated_at"`
}

// validate checks everything that does not depend on the book.
func (b body) validate() (u update, invalid map[string]string) {
	const required = "wajib diisi"
	invalid = map[string]string{}
	if b.Status != nil {
		switch u.status = *b.Status; u.status {
		case Unread, Reading, Finished:
		default:
			invalid["status"] = "harus unread, reading, atau finished"
		}
	}
	if b.Page != nil || b.Percentage != nil || b.Status == nil {
		switch {
		case b.Page == nil:
			invalid["page"] = required
		case *b.Page < 1:
			invalid["page"] = "harus minimal 1"
		}
		switch {
		case b.Percentage == nil:
			invalid["percentage"] = required
		case *b.Percentage < 0 || *b.Percentage > 100:
			invalid["percentage"] = "harus antara 0 dan 100"
		}
		if invalid["page"] == "" && invalid["percentage"] == "" {
			u.position = &position{*b.Page, *b.Percentage}
		}
	}
	if b.ClientUpdatedAt == nil {
		invalid["client_updated_at"] = required
		return u, invalid
	}
	t, err := time.Parse(time.RFC3339, *b.ClientUpdatedAt)
	if err != nil || t.Unix() < 0 {
		invalid["client_updated_at"] = "harus berupa waktu RFC 3339, mis. 2026-12-22T10:00:00Z"
	}
	u.clientUpdatedAt = t
	return u, invalid
}

func bookID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "bookId"), 10, 64)
	if err != nil || id < 1 {
		notFound(w)
		return 0, false
	}
	return id, true
}

func notFound(w http.ResponseWriter) {
	httpx.WriteError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan.")
}

func (h handlers) fail(w http.ResponseWriter, r *http.Request, err error) {
	var pages errPageRange
	switch {
	case errors.Is(err, sql.ErrNoRows):
		notFound(w)
	case errors.Is(err, auth.ErrNoUser):
		auth.WriteUnauthorized(w)
	case errors.As(err, &pages) && pages.pageCount < 1:
		httpx.WriteValidationError(w, map[string]string{"page": "buku ini tidak memiliki halaman"})
	case errors.As(err, &pages):
		httpx.WriteValidationError(w, map[string]string{"page": fmt.Sprintf("harus antara 1 dan %d", pages.pageCount)})
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Cache-Control", "no-store") // another device may write at any time
	httpx.WriteJSON(w, http.StatusOK, v)
}
