package annotation

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// errForbidden means that the user can see the annotation, because it is public,
// but may not change it. Annotations the user cannot see are sql.ErrNoRows.
var errForbidden = errors.New("annotation of another user")

// duplicateNoteError means that the highlight already has a note.
type duplicateNoteError struct{ noteID int64 }

func (e *duplicateNoteError) Error() string {
	return fmt.Sprintf("the highlight already has note %d", e.noteID)
}

// requireOwner checks whether userID may change an annotation of ownerID.
func requireOwner(userID, ownerID int64, public bool) error {
	switch {
	case userID == ownerID:
		return nil
	case public:
		return errForbidden
	default:
		return sql.ErrNoRows
	}
}

// requirePage returns sql.ErrNoRows if there is no such book for the user, and an
// *invalidError if it has fewer pages.
func requirePage(ctx context.Context, q db.Queryer, userID, bookID, page int64) error {
	n, err := pageCount(ctx, q, access.Viewer(userID), bookID)
	if err != nil || page <= n {
		return err
	}
	problem := fmt.Sprintf("harus antara 1 dan %d", n)
	if n < 1 {
		problem = "buku ini tidak memiliki halaman"
	}
	return &invalidError{fields: map[string]string{"page": problem}}
}

func getBookmark(ctx context.Context, q db.Queryer, userID, id int64) (Bookmark, error) {
	return one(queryBookmarks(ctx, q, access.Viewer(userID), "b.id = ? AND b.user_id = ?", id, userID))
}

// getHighlight also returns those of other users.
func getHighlight(ctx context.Context, q db.Queryer, userID, id int64) (Highlight, error) {
	return one(queryHighlights(ctx, q, access.Viewer(userID), "h.id = ?", id))
}

// getNote also returns those of other users.
func getNote(ctx context.Context, q db.Queryer, userID, id int64) (Note, error) {
	return one(queryNotes(ctx, q, access.Viewer(userID), "n.id = ?", id))
}

// ownHighlight returns a highlight that userID may change.
func ownHighlight(ctx context.Context, q db.Queryer, userID, id int64) (Highlight, error) {
	h, err := getHighlight(ctx, q, userID, id)
	if err == nil {
		err = requireOwner(userID, h.UserID, h.IsPublic)
	}
	return h, err
}

// ownNote returns a note that userID may change.
func ownNote(ctx context.Context, q db.Queryer, userID, id int64) (Note, error) {
	n, err := getNote(ctx, q, userID, id)
	if err == nil {
		err = requireOwner(userID, n.UserID, n.IsPublic)
	}
	return n, err
}

// saveBookmark creates the bookmark, or changes the label of the one that the
// user already has on this page. A nil label keeps the present one.
func saveBookmark(ctx context.Context, tx *sql.Tx, userID, bookID, page int64, label *string, now time.Time) (b Bookmark, created bool, err error) {
	b, err = one(queryBookmarks(ctx, tx, access.Viewer(userID), "b.user_id = ? AND b.book_id = ? AND b.page = ?", userID, bookID, page))
	switch {
	case err == nil && (label == nil || *label == b.Label):
		return b, false, nil
	case err == nil:
		b, err = setLabel(ctx, tx, userID, b.ID, *label)
		return b, false, err
	case !errors.Is(err, sql.ErrNoRows):
		return b, false, err
	}
	if label == nil {
		label = new(string)
	}
	id, err := insert(ctx, tx, "INSERT INTO bookmarks (user_id, book_id, page, label, created_at) VALUES (?, ?, ?, ?, ?)",
		userID, bookID, page, *label, now)
	if err != nil {
		return b, false, err
	}
	b, err = getBookmark(ctx, tx, userID, id)
	return b, true, err
}

func setLabel(ctx context.Context, tx *sql.Tx, userID, id int64, label string) (Bookmark, error) {
	if _, err := tx.ExecContext(ctx, "UPDATE bookmarks SET label = ? WHERE id = ? AND user_id = ?", label, id, userID); err != nil {
		return Bookmark{}, err
	}
	return getBookmark(ctx, tx, userID, id)
}

// insertHighlight stores a valid highlight. It ignores the ID, the note and the
// times of h. The book must exist.
func insertHighlight(ctx context.Context, tx *sql.Tx, h Highlight, now time.Time) (id int64, err error) {
	if id, err = addHighlight(ctx, tx, h, now); err != nil {
		return 0, err
	}
	return id, db.HighlightsFTS.Insert(ctx, tx, id)
}

// insertNote stores a valid note. It ignores the ID and the times of n. The book
// must exist, and the highlight must have no note.
func insertNote(ctx context.Context, tx *sql.Tx, n Note, now time.Time) (id int64, err error) {
	if id, err = addNote(ctx, tx, n, now); err != nil {
		return 0, err
	}
	return id, db.NotesFTS.Insert(ctx, tx, id)
}

// addHighlight is insertHighlight without the full-text index, which the caller
// must update in the same transaction.
func addHighlight(ctx context.Context, tx *sql.Tx, h Highlight, now time.Time) (id int64, err error) {
	return insert(ctx, tx, `INSERT INTO highlights (user_id, book_id, page, color, quote, rects, is_public, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		h.UserID, h.BookID, h.Page, h.Color, h.Quote, string(h.Rects), h.IsPublic, now, now)
}

// addNote is insertNote without the full-text index, like addHighlight.
func addNote(ctx context.Context, tx *sql.Tx, n Note, now time.Time) (id int64, err error) {
	return insert(ctx, tx, `INSERT INTO notes (user_id, book_id, highlight_id, page, body, is_public, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		n.UserID, n.BookID, n.HighlightID, n.Page, n.Body, n.IsPublic, now, now)
}

func insert(ctx context.Context, tx *sql.Tx, stmt string, args ...any) (id int64, err error) {
	res, err := tx.ExecContext(ctx, stmt, args...)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// updateNote sets the body and, for page notes, the visibility.
func updateNote(ctx context.Context, tx *sql.Tx, id int64, body string, public bool, now time.Time) error {
	return db.NotesFTS.Update(ctx, tx, id, func() error {
		_, err := tx.ExecContext(ctx, "UPDATE notes SET body = ?, is_public = ?, updated_at = ? WHERE id = ?", body, public, now, id)
		return err
	})
}
