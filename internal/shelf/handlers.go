package shelf

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

const maxBody = 4 << 10

type handlers struct{ *app.Deps }

// Register adds the routes of this package below /api.
func Register(r chi.Router, d *app.Deps) {
	h := handlers{d}
	admin := r.With(auth.RequireRole(auth.RoleAdmin))
	admin.Get("/users/{userId}/shelves", h.listOfUser)
	admin.Get("/users/{userId}/shelves/{shelfId}/books", h.booksOfUser)
	r = r.With(auth.RequireRole(auth.RoleReader))
	r.Get("/shelves", h.list)
	r.Post("/shelves", h.create)
	r.Get("/shelves/{shelfId}", h.get)
	r.Patch("/shelves/{shelfId}", h.update)
	r.Delete("/shelves/{shelfId}", h.remove)
	r.Get("/shelves/{shelfId}/books", h.books)
	r.Post("/shelves/{shelfId}/books/{bookId}", h.changeBook(addBook))
	r.Delete("/shelves/{shelfId}/books/{bookId}", h.changeBook(removeBook))
}

func (h handlers) list(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	var shelves []Shelf
	err := view(r.Context(), h.DB, func(tx *sql.Tx) (err error) {
		shelves, err = list(r.Context(), tx, u.ID)
		return err
	})
	h.respond(w, r, err, http.StatusOK, map[string]any{"items": shelves})
}

func (h handlers) create(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	name, public, ok := readBody(w, r, true)
	if !ok {
		return
	}
	var s Shelf
	err := write(r.Context(), h.DB, func(tx *sql.Tx) (err error) {
		s, err = create(r.Context(), tx, u.ID, *name, public != nil && *public)
		return err
	})
	if err == nil {
		w.Header().Set("Location", fmt.Sprintf("/api/shelves/%d", s.ID))
	}
	h.respond(w, r, err, http.StatusCreated, s)
}

func (h handlers) get(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	var s Shelf
	err := view(r.Context(), h.DB, func(tx *sql.Tx) (err error) {
		s, err = get(r.Context(), tx, u.ID, pathID(r, "shelfId"))
		return err
	})
	h.respond(w, r, err, http.StatusOK, s)
}

func (h handlers) update(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	name, public, ok := readBody(w, r, false)
	if !ok {
		return
	}
	var s Shelf
	err := write(r.Context(), h.DB, func(tx *sql.Tx) (err error) {
		s, err = update(r.Context(), tx, u.ID, pathID(r, "shelfId"), name, public)
		return err
	})
	h.respond(w, r, err, http.StatusOK, s)
}

func (h handlers) remove(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	err := write(r.Context(), h.DB, func(tx *sql.Tx) error {
		return remove(r.Context(), tx, u.ID, pathID(r, "shelfId"))
	})
	h.respond(w, r, err, http.StatusNoContent, nil)
}

func (h handlers) books(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	id := pathID(r, "shelfId")
	w.Header().Set("Cache-Control", "no-store")
	err := catalog.ServeBooks(w, r, h.Deps, id, func(ctx context.Context, tx *sql.Tx) error {
		return checked(ctx, func(tx *sql.Tx) error {
			_, err := get(ctx, tx, u.ID, id)
			return err
		})(tx)
	})
	if err != nil {
		h.fail(w, r, err)
	}
}

// listOfUser shows an admin all shelves of one user.
func (h handlers) listOfUser(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	var shelves []Shelf
	err := view(r.Context(), h.DB, func(tx *sql.Tx) (err error) {
		shelves, err = listOf(r.Context(), tx, u.ID, pathID(r, "userId"))
		return err
	})
	h.respond(w, r, err, http.StatusOK, map[string]any{"items": shelves})
}

// booksOfUser shows an admin the books on any shelf of one user, with the
// progress of that user.
func (h handlers) booksOfUser(w http.ResponseWriter, r *http.Request) {
	userID, id := pathID(r, "userId"), pathID(r, "shelfId")
	// By time, not by title: the cursor in the URL holds the key of the last book.
	q := catalog.Query{UserID: userID, ShelfID: id, Sort: catalog.SortNewest}
	err := catalog.ServeUserBooks(w, r, h.Deps, q, func(ctx context.Context, tx *sql.Tx) error {
		return checked(ctx, func(tx *sql.Tx) error { return checkOwnedBy(ctx, tx, userID, id) })(tx)
	})
	if err != nil {
		h.fail(w, r, err)
	}
}

// changeBook handles a request for one book of a shelf.
func (h handlers) changeBook(change func(ctx context.Context, tx *sql.Tx, userID, id, bookID int64) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, _ := auth.CurrentUser(r.Context())
		err := write(r.Context(), h.DB, func(tx *sql.Tx) error {
			return change(r.Context(), tx, u.ID, pathID(r, "shelfId"), pathID(r, "bookId"))
		})
		h.respond(w, r, err, http.StatusNoContent, nil)
	}
}

// pathID returns 0, which no row has, if the parameter is not an id.
func pathID(r *http.Request, param string) int64 {
	id, err := strconv.ParseInt(chi.URLParam(r, param), 10, 64)
	if err != nil {
		return 0
	}
	return id
}

// readBody reads a ShelfCreate, or a ShelfUpdate if isNew is false. What was left
// out is nil. If ok is false it has already written the error response.
func readBody(w http.ResponseWriter, r *http.Request, isNew bool) (name *string, public *bool, ok bool) {
	var body struct {
		Name     *string `json:"name"`
		IsPublic *bool   `json:"is_public"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return nil, nil, false
	}
	problem := ""
	switch {
	case body.Name != nil:
		problem = textline.Clean(body.Name, 1, maxName)
	case isNew:
		problem = "wajib diisi"
	case body.IsPublic == nil:
		problem = "isi name atau is_public"
	}
	if problem != "" {
		httpx.WriteValidationError(w, map[string]string{"name": problem})
		return nil, nil, false
	}
	return body.Name, body.IsPublic, true
}

// respond writes v, or the error response if err is not nil.
func (h handlers) respond(w http.ResponseWriter, r *http.Request, err error, status int, v any) {
	switch {
	case err != nil:
		h.fail(w, r, err)
	case status == http.StatusNoContent:
		w.WriteHeader(status)
	default:
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteJSON(w, status, v)
	}
}

func (h handlers) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrNoUser):
		auth.WriteUnauthorized(w)
	case errors.Is(err, sql.ErrNoRows):
		httpx.WriteError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan.")
	case errors.Is(err, errNotOwner):
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses untuk tindakan ini.")
	case db.IsUniqueViolation(err):
		httpx.WriteErrorDetails(w, http.StatusConflict, "duplicate", "Anda sudah punya rak dengan nama ini.",
			map[string]string{"field": "name"})
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}
