// Package access holds the one rule about who may see a book (PRD D48).
//
// A private book is visible to its uploader, whatever their role is now, and to
// admins. For everybody else it does not exist: every query that returns books,
// or anything that belongs to them, must contain the condition of Visible or run
// after CheckBook in the same transaction.
package access

import (
	"context"
	"strconv"
	"strings"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Viewer is the id of the user who will see the result of a query. It is a type
// of its own because it can differ from the user whose data is read: admins look
// at the reading and annotations of others. The zero Viewer sees only the books
// that everybody sees.
type Viewer int64

// Visible returns an SQL condition that is true if the viewer may see the book
// whose id is the expression bookID, such as "b.id" or "n.book_id". It has no
// placeholders. bookID must be constant text, never input.
//
// The set of hidden books does not depend on the row, so SQLite reads it once
// per query, from a partial index on the private books.
func Visible(viewer Viewer, bookID string) string {
	return strings.NewReplacer("{book}", bookID, "{viewer}", strconv.FormatInt(int64(viewer), 10)).Replace(
		`{book} NOT IN (SELECT hidden.id FROM books hidden WHERE hidden.is_private = 1 AND hidden.uploaded_by IS NOT {viewer}
			AND NOT EXISTS (SELECT 1 FROM users WHERE id = {viewer} AND role = 'admin'))`)
}

// CheckBook returns sql.ErrNoRows if there is no such book for the viewer.
func CheckBook(ctx context.Context, q db.Queryer, viewer Viewer, bookID int64) error {
	var one int
	return q.QueryRowContext(ctx, "SELECT 1 FROM books b WHERE b.id = ? AND "+Visible(viewer, "b.id"), bookID).Scan(&one) //nolint:gosec // G202: Visible has no input
}
