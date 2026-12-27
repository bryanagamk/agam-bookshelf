package catalog

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// UserBook is the schema UserBook of the API contract. It is not a Book, whose
// progress is that of the current user: here it is that of the user in the URL.
type UserBook struct {
	Book     BookRef   `json:"book"`
	Progress *Progress `json:"progress"` // nil = never opened
}

// BookRef is the schema BookRef of the API contract.
type BookRef struct {
	ID        int64   `json:"id"`
	Title     string  `json:"title"`
	CoverURL  *string `json:"cover_url"`
	PageCount int64   `json:"page_count"`
}

type userBookPage struct {
	Items      []UserBook `json:"items"`
	NextCursor *string    `json:"next_cursor"`
}

// ServeUserBooks answers a request of an admin with books and how far q.UserID,
// not the admin, has read them. The parameters of the request
// are cursor and limit; everything else is up to q. check and the result are as
// for ServeBooks: an error of check is returned without a response.
func ServeUserBooks(w http.ResponseWriter, r *http.Request, d *app.Deps, q Query, check func(ctx context.Context, tx *sql.Tx) error) error {
	p := parseParams(r)
	q.Cursor, q.Limit = p.values.Get("cursor"), p.limit(defaultLimit, maxLimit)
	var refused error
	w.Header().Set("Cache-Control", "no-store")
	respond(w, r, d, p, func(ctx context.Context, tx *sql.Tx, adminID int64) (any, error) {
		if refused = check(ctx, tx); refused != nil {
			return nil, errRefused
		}
		q.Viewer = access.Viewer(adminID)
		list, err := List(ctx, tx, q)
		page := userBookPage{make([]UserBook, len(list.Items)), list.NextCursor}
		for i, b := range list.Items {
			page.Items[i] = UserBook{BookRef{b.ID, b.Title, b.CoverURL, b.PageCount}, b.Progress}
		}
		return page, err
	})
	return refused
}

// userReading lists the books that a user has opened, latest first.
func userReading(d *app.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(chi.URLParam(r, "userId"), 10, 64)
		if err != nil {
			id = 0 // which no user has
		}
		q := Query{UserID: id, Opened: true, Sort: SortLastRead}
		err = ServeUserBooks(w, r, d, q, func(ctx context.Context, tx *sql.Tx) error { return auth.FindUser(ctx, tx, id) })
		switch {
		case errors.Is(err, sql.ErrNoRows):
			httpx.WriteError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan.")
		case err != nil:
			httpx.WriteInternalError(w, r, d.Logger, err)
		}
	}
}
