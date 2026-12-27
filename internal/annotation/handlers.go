package annotation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/annotation/mdcodec"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// maxBody has room for a quote or note of the maximum length in which every
// character is written as two \u escapes (120 KB), and for 200 rects.
const maxBody = 256 << 10

type handlers struct {
	*app.Deps
	now  func() time.Time
	view func(context.Context, func(db.Queryer) error) error // DB.View; tests intervene between the queries

	imports *turns
}

func newHandlers(d *app.Deps, now func() time.Time) handlers {
	return handlers{
		Deps: d,
		now:  now,
		view: func(ctx context.Context, fn func(db.Queryer) error) error {
			return d.DB.View(ctx, func(tx *sql.Tx) error { return fn(tx) })
		},
		imports: &turns{keys: map[int64]chan struct{}{}},
	}
}

// Register adds the routes of this package below /api.
func Register(r chi.Router, d *app.Deps) { register(r, newHandlers(d, time.Now)) }

func register(r chi.Router, h handlers) {
	admin := r.With(auth.RequireRole(auth.RoleAdmin))
	admin.Get("/users/{userId}/annotations/books", h.annotatedBooksOfUser)
	admin.Get("/users/{userId}/books/{bookId}/annotations", h.bookAnnotationsOfUser)

	r = r.With(auth.RequireRole(auth.RoleReader))
	r.Get("/books/{bookId}/annotations", h.bookAnnotations)
	r.Get("/books/{bookId}/annotations/public", h.publicAnnotations)
	r.Get("/books/{bookId}/annotations/export", h.export)

	r.Get("/annotations", h.search)
	r.Get("/annotations/books", h.annotatedBooks)
	limiter := &rateLimiter{limit: importLimit, window: importWindow, now: h.now, accepted: map[int64][]time.Time{}}
	r.With(limiter.middleware).Post("/annotations/import", h.importFile)

	r.Post("/bookmarks", h.createBookmark)
	r.Get("/bookmarks/{bookmarkId}", h.getBookmark)
	r.Patch("/bookmarks/{bookmarkId}", h.updateBookmark)
	r.Delete("/bookmarks/{bookmarkId}", h.deleteBookmark)

	r.Post("/highlights", h.createHighlight)
	r.Get("/highlights/{highlightId}", h.getHighlight)
	r.Patch("/highlights/{highlightId}", h.updateHighlight)
	r.Delete("/highlights/{highlightId}", h.deleteHighlight)

	r.Post("/notes", h.createNote)
	r.Get("/notes/{noteId}", h.getNote)
	r.Patch("/notes/{noteId}", h.updateNote)
	r.Delete("/notes/{noteId}", h.deleteNote)
}

func (h handlers) bookAnnotations(w http.ResponseWriter, r *http.Request) {
	serveBook(h, w, r, loadBook)
}

func (h handlers) publicAnnotations(w http.ResponseWriter, r *http.Request) {
	serveBook(h, w, r, loadPublic)
}

// serveBook answers with what load returns for the user and the book in the
// path. load sees one snapshot of the database.
func serveBook[T any](h handlers, w http.ResponseWriter, r *http.Request,
	load func(ctx context.Context, q db.Queryer, userID, bookID int64) (T, error),
) {
	id, err := pathID(r, "bookId")
	var a T
	if err == nil {
		err = h.view(r.Context(), func(q db.Queryer) error {
			a, err = load(r.Context(), q, userID(r), id)
			return err
		})
	}
	h.respond(w, r, http.StatusOK, a, err)
}

// ---- Bookmarks ----

func (h handlers) createBookmark(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BookID *int64  `json:"book_id"`
		Page   *int64  `json:"page"`
		Label  *string `json:"label"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	var c checker
	bookID, page := c.positive("book_id", body.BookID), c.positive("page", body.Page)
	if body.Label != nil {
		*body.Label = c.label(*body.Label)
	}
	what := creation{key: c.key(r), kind: "bookmark", userID: userID(r), bookID: bookID}
	var created bool
	var b Bookmark
	err := h.write(r, c.err(), func(ctx context.Context, tx *sql.Tx) (err error) {
		get := func(ctx context.Context, q db.Queryer, id int64) (Bookmark, error) {
			return getBookmark(ctx, q, userID(r), id)
		}
		b, created, err = once(ctx, tx, what, get, func() (b Bookmark, id int64, created bool, err error) {
			if err = requirePage(ctx, tx, bookID, page); err == nil {
				b, created, err = saveBookmark(ctx, tx, userID(r), bookID, page, body.Label, h.now())
			}
			return b, b.ID, created, err
		})
		return err
	})
	h.respond(w, r, createdStatus(created), b, err)
}

func (h handlers) getBookmark(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "bookmarkId")
	var b Bookmark
	if err == nil {
		b, err = getBookmark(r.Context(), h.DB.Read(), userID(r), id)
	}
	h.respond(w, r, http.StatusOK, b, err)
}

func (h handlers) updateBookmark(w http.ResponseWriter, r *http.Request) {
	id, idErr := pathID(r, "bookmarkId")
	var body struct {
		Label *string `json:"label"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	var c checker
	label := ""
	if body.Label == nil {
		c.fail("label", required)
	} else {
		label = c.label(*body.Label)
	}
	var b Bookmark
	err := h.write(r, errors.Join(idErr, c.err()), func(ctx context.Context, tx *sql.Tx) (err error) {
		b, err = setLabel(ctx, tx, userID(r), id, label)
		return err
	})
	h.respond(w, r, http.StatusOK, b, err)
}

func (h handlers) deleteBookmark(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "bookmarkId")
	err = h.write(r, err, func(ctx context.Context, tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, "DELETE FROM bookmarks WHERE id = ? AND user_id = ?", id, userID(r))
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n > 0 {
			return err
		}
		return sql.ErrNoRows
	})
	h.respond(w, r, http.StatusNoContent, nil, err)
}

// ---- Highlights ----

func (h handlers) createHighlight(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BookID   *int64          `json:"book_id"`
		Page     *int64          `json:"page"`
		Color    *string         `json:"color"`
		Quote    *string         `json:"quote"`
		Rects    json.RawMessage `json:"rects"`
		IsPublic bool            `json:"is_public"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	var c checker
	hl := Highlight{
		UserID: userID(r), BookID: c.positive("book_id", body.BookID), Page: c.positive("page", body.Page), Color: "yellow",
		Quote: c.text("quote", body.Quote), Rects: c.rects(body.Rects), IsPublic: body.IsPublic,
	}
	if body.Color != nil {
		hl.Color = *body.Color
		c.color(hl.Color)
	}
	what := creation{key: c.key(r), kind: "highlight", userID: hl.UserID, bookID: hl.BookID}
	var created bool
	err := h.write(r, c.err(), func(ctx context.Context, tx *sql.Tx) (err error) {
		hl, created, err = once(ctx, tx, what, getHighlight, func() (Highlight, int64, bool, error) {
			if err := requirePage(ctx, tx, hl.BookID, hl.Page); err != nil {
				return hl, 0, false, err
			}
			id, err := insertHighlight(ctx, tx, hl, h.now())
			if err != nil {
				return hl, 0, false, err
			}
			hl, err := getHighlight(ctx, tx, id)
			return hl, id, true, err
		})
		return err
	})
	h.respond(w, r, createdStatus(created), hl, err)
}

func (h handlers) getHighlight(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "highlightId")
	var hl Highlight
	if err == nil {
		hl, err = getHighlight(r.Context(), h.DB.Read(), id)
	}
	if err == nil {
		// Public ones of others are only in the public list.
		err = requireOwner(userID(r), hl.UserID, false)
	}
	h.respond(w, r, http.StatusOK, hl, err)
}

func (h handlers) updateHighlight(w http.ResponseWriter, r *http.Request) {
	id, idErr := pathID(r, "highlightId")
	var body struct {
		Color    *string `json:"color"`
		IsPublic *bool   `json:"is_public"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	var c checker
	if body.Color != nil {
		c.color(*body.Color)
	} else if body.IsPublic == nil {
		c.fail("color", "wajib diisi bila is_public tidak dikirim")
	}
	var hl Highlight
	err := h.write(r, errors.Join(idErr, c.err()), func(ctx context.Context, tx *sql.Tx) (err error) {
		if hl, err = ownHighlight(ctx, tx, userID(r), id); err != nil {
			return err
		}
		if body.Color != nil {
			hl.Color = *body.Color
		}
		if body.IsPublic != nil {
			hl.IsPublic = *body.IsPublic
		}
		// Neither column is in the full-text index.
		if _, err = tx.ExecContext(ctx, "UPDATE highlights SET color = ?, is_public = ?, updated_at = ? WHERE id = ?",
			hl.Color, hl.IsPublic, h.now(), id); err != nil {
			return err
		}
		hl, err = getHighlight(ctx, tx, id)
		return err
	})
	h.respond(w, r, http.StatusOK, hl, err)
}

func (h handlers) deleteHighlight(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "highlightId")
	var hl Highlight
	err = h.write(r, err, func(ctx context.Context, tx *sql.Tx) (err error) {
		hl, err = ownHighlight(ctx, tx, userID(r), id)
		if err = orModerate(ctx, tx, userID(r), err); err != nil {
			return err
		}
		return db.DeleteHighlight(ctx, tx, id)
	})
	if err == nil {
		h.audit(r, "delete_highlight", hl.UserID, hl.BookID, id)
	}
	h.respond(w, r, http.StatusNoContent, nil, err)
}

// ---- Notes ----

func (h handlers) createNote(w http.ResponseWriter, r *http.Request) {
	var body struct {
		BookID      *int64  `json:"book_id"`
		HighlightID *int64  `json:"highlight_id"`
		Page        *int64  `json:"page"`
		Body        *string `json:"body"`
		IsPublic    *bool   `json:"is_public"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	var c checker
	n := Note{UserID: userID(r), BookID: c.positive("book_id", body.BookID), HighlightID: body.HighlightID, Body: c.body(body.Body)}
	if n.HighlightID != nil {
		c.positive("highlight_id", n.HighlightID)
		if body.IsPublic != nil {
			c.fail("is_public", followsHighlight)
		}
	} else if body.IsPublic != nil {
		n.IsPublic = *body.IsPublic
	}
	if n.HighlightID == nil || body.Page != nil {
		n.Page = c.positive("page", body.Page)
	}
	what := creation{key: c.key(r), kind: "note", userID: n.UserID, bookID: n.BookID}
	var created bool
	err := h.write(r, c.err(), func(ctx context.Context, tx *sql.Tx) (err error) {
		n, created, err = once(ctx, tx, what, getNote, func() (_ Note, id int64, created bool, err error) {
			if n.HighlightID == nil {
				err = requirePage(ctx, tx, n.BookID, n.Page)
			} else {
				n.Page, err = attachTo(ctx, tx, n)
			}
			if err != nil {
				return n, 0, false, err
			}
			if id, err = insertNote(ctx, tx, n, h.now()); err != nil {
				return n, 0, false, err
			}
			n, err := getNote(ctx, tx, id)
			return n, id, true, err
		})
		return err
	})
	h.respond(w, r, createdStatus(created), n, err)
}

const followsHighlight = "note pada highlight mengikuti visibilitas highlight"

// attachTo checks that the new note n can be put on its highlight, and returns
// the page of that.
func attachTo(ctx context.Context, tx *sql.Tx, n Note) (page int64, err error) {
	hl, err := ownHighlight(ctx, tx, n.UserID, *n.HighlightID)
	switch {
	case err != nil:
		return 0, err
	case hl.BookID != n.BookID:
		return 0, sql.ErrNoRows
	case n.Page != 0 && n.Page != hl.Page:
		return 0, &invalidError{fields: map[string]string{"page": fmt.Sprintf("harus sama dengan halaman highlight (%d)", hl.Page)}}
	case hl.Note != nil:
		return 0, &duplicateNoteError{hl.Note.ID}
	}
	return hl.Page, nil
}

func (h handlers) getNote(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "noteId")
	var n Note
	if err == nil {
		n, err = getNote(r.Context(), h.DB.Read(), id)
	}
	if err == nil {
		err = requireOwner(userID(r), n.UserID, false)
	}
	h.respond(w, r, http.StatusOK, n, err)
}

func (h handlers) updateNote(w http.ResponseWriter, r *http.Request) {
	id, idErr := pathID(r, "noteId")
	var body struct {
		Body     *string `json:"body"`
		IsPublic *bool   `json:"is_public"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	var c checker
	if body.Body != nil {
		c.body(body.Body)
	} else if body.IsPublic == nil {
		c.fail("body", "wajib diisi bila is_public tidak dikirim")
	}
	var n Note
	err := h.write(r, errors.Join(idErr, c.err()), func(ctx context.Context, tx *sql.Tx) (err error) {
		if n, err = ownNote(ctx, tx, userID(r), id); err != nil {
			return err
		}
		if body.Body != nil {
			n.Body = *body.Body
		}
		if body.IsPublic != nil {
			if n.HighlightID != nil {
				return &invalidError{fields: map[string]string{"is_public": followsHighlight}}
			}
			n.IsPublic = *body.IsPublic
		}
		if err = updateNote(ctx, tx, id, n.Body, n.IsPublic && n.HighlightID == nil, h.now()); err != nil {
			return err
		}
		n, err = getNote(ctx, tx, id)
		return err
	})
	h.respond(w, r, http.StatusOK, n, err)
}

func (h handlers) deleteNote(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "noteId")
	var n Note
	err = h.write(r, err, func(ctx context.Context, tx *sql.Tx) (err error) {
		n, err = ownNote(ctx, tx, userID(r), id)
		if err = orModerate(ctx, tx, userID(r), err); err != nil {
			return err
		}
		return db.DeleteNote(ctx, tx, id)
	})
	if err == nil {
		h.audit(r, "delete_note", n.UserID, n.BookID, id)
	}
	h.respond(w, r, http.StatusNoContent, nil, err)
}

// ---- Shared ----

func userID(r *http.Request) int64 {
	u, _ := auth.CurrentUser(r.Context()) // the routes require a user
	return u.ID
}

// pathID returns sql.ErrNoRows if the id in the path cannot exist.
func pathID(r *http.Request, name string) (int64, error) {
	id, err := strconv.ParseInt(chi.URLParam(r, name), 10, 64)
	if err != nil || id < 1 {
		return 0, sql.ErrNoRows
	}
	return id, nil
}

// write runs fn in a write transaction, unless the request is already known to
// be invalid. fn must check access itself: what was read before the transaction
// may have changed.
func (h handlers) write(r *http.Request, invalid error, fn func(context.Context, *sql.Tx) error) error {
	if invalid != nil {
		return invalid
	}
	return h.writeAs(r.Context(), func(tx *sql.Tx) error { return fn(r.Context(), tx) })
}

// writeAs runs fn in a write transaction for the current user, who must still
// exist.
func (h handlers) writeAs(ctx context.Context, fn func(tx *sql.Tx) error) error {
	return h.DB.Write(ctx, func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		return fn(tx)
	})
}

// respond answers with v, or with the error if there is one.
func (h handlers) respond(w http.ResponseWriter, r *http.Request, status int, v any, err error) {
	var invalid *invalidError
	var duplicate *duplicateNoteError
	var badRequest badRequestError
	var badFile *mdcodec.FileError
	var noBook *shaMismatchError
	switch {
	case err == nil && v == nil:
		w.WriteHeader(status)
	case err == nil:
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteJSON(w, status, v)
	case errors.Is(err, sql.ErrNoRows): // first: it may be joined with an invalidError
		httpx.WriteError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan.")
	case errors.Is(err, errGone):
		httpx.WriteError(w, http.StatusGone, "not_found", "Anotasi ini sudah dihapus.")
	case errors.Is(err, auth.ErrNoUser):
		auth.WriteUnauthorized(w)
	case errors.Is(err, errForbidden):
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses untuk tindakan ini.")
	case errors.As(err, &invalid) && invalid.reason != "":
		message := "Beberapa field tidak valid."
		if invalid.reason == string(mdcodec.ReasonUnsafeContent) {
			message = "Isi note mengandung konten yang tidak diizinkan."
		}
		httpx.WriteErrorDetails(w, http.StatusUnprocessableEntity, "validation_failed", message,
			map[string]any{"fields": invalid.fields, "reason_code": invalid.reason})
	case errors.As(err, &invalid):
		httpx.WriteValidationError(w, invalid.fields)
	case errors.As(err, &duplicate):
		httpx.WriteErrorDetails(w, http.StatusConflict, "duplicate", "Highlight ini sudah memiliki note. Ubah note yang ada.",
			map[string]any{"field": "highlight_id", "existing_note_id": duplicate.noteID})
	case errors.As(err, &badRequest):
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", badRequest.Error())
	case errors.As(err, &badFile):
		respondFileError(w, badFile)
	case errors.As(err, &noBook):
		httpx.WriteErrorDetails(w, http.StatusUnprocessableEntity, "sha_mismatch", "Buku dengan SHA-256 pada file ini tidak ada di koleksi.",
			map[string]string{"book_sha256": noBook.sha256})
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}
