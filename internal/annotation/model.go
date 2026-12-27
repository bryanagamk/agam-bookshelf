// Package annotation serves the bookmarks, highlights and notes of users
// (/api/books/{bookId}/annotations…, /api/annotations…, /api/bookmarks, /api/highlights, /api/notes,
// and for admins /api/users/{userId}/annotations/books and …/books/{bookId}/annotations).
//
//   - model.go: the API types and the queries that load them
//   - store.go: access rules and writes, for use inside db.Write
//   - public.go: the public annotations of others, and their moderation
//   - books.go: the books with annotations, and how many
//   - user.go: all annotations of one user, for admins
//   - search.go: the search across books
//   - export.go, import.go: Markdown files, limits.go: how many at a time
//   - validate.go: checks that need no database. Everything that passes them
//     can be exported and imported again (see package mdcodec)
//   - handlers.go: HTTP
package annotation

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Bookmark is the Bookmark schema of the API.
type Bookmark struct {
	ID        int64     `json:"id"`
	BookID    int64     `json:"book_id"`
	Page      int64     `json:"page"`
	Label     string    `json:"label"`
	CreatedAt time.Time `json:"created_at"`
}

// Highlight is the Highlight schema of the API.
type Highlight struct {
	ID        int64           `json:"id"`
	UserID    int64           `json:"-"`
	BookID    int64           `json:"book_id"`
	Page      int64           `json:"page"`
	Color     string          `json:"color"`
	Quote     string          `json:"quote"`
	Rects     json.RawMessage `json:"rects"` // stored as JSON
	IsPublic  bool            `json:"is_public"`
	Note      *Note           `json:"note"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`
}

// Note is the Note schema of the API. IsPublic is the effective visibility: a
// note on a highlight is as visible as the highlight.
type Note struct {
	ID          int64     `json:"id"`
	UserID      int64     `json:"-"`
	BookID      int64     `json:"book_id"`
	HighlightID *int64    `json:"highlight_id"` // nil = page note
	Page        int64     `json:"page"`
	Body        string    `json:"body"`
	IsPublic    bool      `json:"is_public"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// The queries below return only annotations in books that the viewer may see.
// They take the rest of the statement after WHERE: a condition and ORDER BY. It
// must be a constant; pass values as args.

func queryBookmarks(ctx context.Context, q db.Queryer, viewer access.Viewer, rest string, args ...any) ([]Bookmark, error) {
	return query(ctx, q, func(rows *sql.Rows) (b Bookmark, err error) {
		return b, rows.Scan(&b.ID, &b.BookID, &b.Page, &b.Label, &b.CreatedAt)
	}, `SELECT b.id, b.book_id, b.page, b.label, b.created_at FROM bookmarks b WHERE `+access.Visible(viewer, "b.book_id")+` AND `+rest, args)
}

// queryHighlights loads highlights h with their notes n.
func queryHighlights(ctx context.Context, q db.Queryer, viewer access.Viewer, rest string, args ...any) ([]Highlight, error) {
	return query(ctx, q, func(rows *sql.Rows) (Highlight, error) {
		var h Highlight
		var rects string
		var noteID, noteUser sql.NullInt64
		var body sql.NullString
		var created, updated sql.NullTime
		err := rows.Scan(&h.ID, &h.UserID, &h.BookID, &h.Page, &h.Color, &h.Quote, &rects, &h.IsPublic, &h.CreatedAt, &h.UpdatedAt,
			&noteID, &noteUser, &body, &created, &updated)
		h.Rects = json.RawMessage(rects)
		if noteID.Valid {
			h.Note = &Note{
				ID: noteID.Int64, UserID: noteUser.Int64, BookID: h.BookID, HighlightID: &h.ID, Page: h.Page,
				Body: body.String, IsPublic: h.IsPublic, CreatedAt: created.Time, UpdatedAt: updated.Time,
			}
		}
		return h, err
	}, `SELECT h.id, h.user_id, h.book_id, h.page, h.color, h.quote, h.rects, h.is_public, h.created_at, h.updated_at,
		n.id, n.user_id, n.body, n.created_at, n.updated_at
		FROM highlights h LEFT JOIN notes n ON n.highlight_id = h.id WHERE `+access.Visible(viewer, "h.book_id")+` AND `+rest, args)
}

// queryNotes loads notes n, both page notes and notes on a highlight h.
func queryNotes(ctx context.Context, q db.Queryer, viewer access.Viewer, rest string, args ...any) ([]Note, error) {
	return query(ctx, q, func(rows *sql.Rows) (n Note, err error) {
		return n, rows.Scan(&n.ID, &n.UserID, &n.BookID, &n.HighlightID, &n.Page, &n.Body, &n.IsPublic, &n.CreatedAt, &n.UpdatedAt)
	}, `SELECT n.id, n.user_id, n.book_id, n.highlight_id, n.page, n.body, COALESCE(h.is_public, n.is_public), n.created_at, n.updated_at
		FROM notes n LEFT JOIN highlights h ON h.id = n.highlight_id WHERE `+access.Visible(viewer, "n.book_id")+` AND `+rest, args)
}

// query returns an empty slice, never nil, if there are no rows.
func query[T any](ctx context.Context, q db.Queryer, scan func(*sql.Rows) (T, error), stmt string, args []any) ([]T, error) {
	rows, err := q.QueryContext(ctx, stmt, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	list := []T{}
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// one returns the only element of a query by id, or sql.ErrNoRows.
func one[T any](list []T, err error) (T, error) {
	if err == nil && len(list) == 0 {
		err = sql.ErrNoRows
	}
	if err != nil {
		var zero T
		return zero, err
	}
	return list[0], nil
}

// bookAnnotations is the BookAnnotations schema of the API.
type bookAnnotations struct {
	BookID     int64       `json:"book_id"`
	Bookmarks  []Bookmark  `json:"bookmarks"`
	Highlights []Highlight `json:"highlights"`
	PageNotes  []Note      `json:"page_notes"`
}

// loadBook returns all annotations of a user in a book. The viewer is another
// user if an admin looks. Pass a transaction, so
// that the parts match. The error is sql.ErrNoRows if there is no such book.
func loadBook(ctx context.Context, q db.Queryer, viewer access.Viewer, userID, bookID int64) (bookAnnotations, error) {
	a := bookAnnotations{BookID: bookID}
	_, err := pageCount(ctx, q, viewer, bookID)
	if err != nil {
		return a, err
	}
	if a.Bookmarks, err = queryBookmarks(ctx, q, viewer, "b.user_id = ? AND b.book_id = ? ORDER BY b.page", userID, bookID); err != nil {
		return a, err
	}
	if a.Highlights, err = queryHighlights(ctx, q, viewer,
		"h.user_id = ? AND h.book_id = ? ORDER BY h.page, h.created_at, h.id", userID, bookID); err != nil {
		return a, err
	}
	a.PageNotes, err = queryNotes(ctx, q, viewer,
		"n.user_id = ? AND n.book_id = ? AND n.highlight_id IS NULL ORDER BY n.page, n.created_at, n.id", userID, bookID)
	return a, err
}

// pageCount returns sql.ErrNoRows if there is no such book for the viewer.
func pageCount(ctx context.Context, q db.Queryer, viewer access.Viewer, bookID int64) (n int64, err error) {
	err = q.QueryRowContext(ctx, "SELECT page_count FROM books b WHERE b.id = ? AND "+access.Visible(viewer, "b.id"), bookID).Scan(&n)
	return n, err
}
