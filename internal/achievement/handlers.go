package achievement

import (
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const maxBody = 8 << 10

type handlers struct {
	*app.Deps
	now func() time.Time
}

// Register adds the routes of this package below /api.
func Register(r chi.Router, d *app.Deps) { register(r, handlers{d, time.Now}) }

func register(r chi.Router, h handlers) {
	r = r.With(auth.RequireRole(auth.RoleReader))
	r.Post("/reading", h.record)
}

// record never answers 404: clients take that for an older server, and it would
// tell whether a book exists.
func (h handlers) record(w http.ResponseWriter, r *http.Request) {
	var body body
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	rec, invalid := body.validate(h.now())
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	u, _ := auth.CurrentUser(r.Context())
	err := save(r.Context(), h.DB, u.ID, rec)
	var pages errPageRange
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, auth.ErrNoUser):
		auth.WriteUnauthorized(w)
	case errors.Is(err, errTooManyPages):
		httpx.WriteValidationError(w, map[string]string{"pages": "paling banyak 2.000 halaman per hari"})
	case errors.As(err, &pages) && pages.pageCount < 1:
		httpx.WriteValidationError(w, map[string]string{"pages": "buku ini tidak memiliki halaman"})
	case errors.As(err, &pages):
		httpx.WriteValidationError(w, map[string]string{"pages": pageRange(pages.pageCount)})
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}

func pageRange(last int) string { return fmt.Sprintf("harus antara 1 dan %d", last) }

type body struct {
	BookID *int64  `json:"book_id"`
	Day    *string `json:"day"`
	Pages  []int   `json:"pages"`
}

// validate checks everything that does not depend on what is stored.
func (b body) validate(now time.Time) (r record, invalid map[string]string) {
	const required = "wajib diisi"
	invalid = map[string]string{}
	switch {
	case b.BookID == nil:
		invalid["book_id"] = required
	case *b.BookID < 1:
		invalid["book_id"] = "harus minimal 1"
	default:
		r.bookID = *b.BookID
	}

	if b.Day == nil {
		invalid["day"] = required
	} else {
		r.day = *b.Day
		first, last := dayRange(now)
		if _, err := time.Parse(time.DateOnly, r.day); err != nil {
			invalid["day"] = "harus berupa tanggal, mis. 2026-12-26"
		} else if r.day < first || r.day > last {
			invalid["day"] = fmt.Sprintf("harus antara %s dan %s", first, last)
		}
	}

	r.pages = b.Pages
	switch {
	case b.Pages == nil:
		invalid["pages"] = required
	case len(b.Pages) < 1 || len(b.Pages) > maxPages:
		invalid["pages"] = fmt.Sprintf("harus berisi 1 sampai %d halaman", maxPages)
	default:
		for _, page := range b.Pages {
			if page < 1 || page > maxPage {
				invalid["pages"] = pageRange(maxPage)
			}
		}
	}
	return r, invalid
}
