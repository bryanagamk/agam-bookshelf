package annotation

import (
	"net/http"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// The handlers here show admins everything that one user has annotated, also what
// is private (PRD D43). They only read. All other routes hide private annotations
// from admins like from everybody else.

func (h handlers) annotatedBooksOfUser(w http.ResponseWriter, r *http.Request) {
	adminID := userID(r)
	var page annotatedBookList
	err := h.viewUser(r, func(q db.Queryer, userID int64) (err error) {
		page.Items, err = loadAnnotatedBooks(r.Context(), q, access.Viewer(adminID), userID)
		return err
	})
	h.respond(w, r, http.StatusOK, page, err)
}

func (h handlers) bookAnnotationsOfUser(w http.ResponseWriter, r *http.Request) {
	adminID := userID(r)
	bookID, err := pathID(r, "bookId")
	var a bookAnnotations
	if err == nil {
		err = h.viewUser(r, func(q db.Queryer, userID int64) (err error) {
			a, err = loadBook(r.Context(), q, access.Viewer(adminID), userID, bookID)
			return err
		})
	}
	h.respond(w, r, http.StatusOK, a, err)
}

// viewUser runs fn on one snapshot of the database, for the user in the path. The
// error is sql.ErrNoRows if there is no such user.
func (h handlers) viewUser(r *http.Request, fn func(q db.Queryer, userID int64) error) error {
	id, err := pathID(r, "userId")
	if err != nil {
		return err
	}
	return h.view(r.Context(), func(q db.Queryer) error {
		if err := auth.FindUser(r.Context(), q, id); err != nil {
			return err
		}
		return fn(q, id)
	})
}
