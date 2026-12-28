// Package progress stores how far each user has read each book
// (/api/books/{bookId}/progress).
//
// Several devices may write; the newest client_updated_at wins. The rules are in
// api/components/schemas/progress.yaml.
package progress

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/achievement"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// maxClockAhead is how far client_updated_at may be ahead of the server clock. A
// device whose clock is further ahead gets the server time instead. Otherwise its
// writes would win over all other devices until that time arrives.
const maxClockAhead = time.Minute

// Status is the ReadingStatus of the API.
type Status string

// The values of Status.
const (
	Unread   Status = "unread"
	Reading  Status = "reading"
	Finished Status = "finished"
)

const finishedPercentage = 99 // PRD D24

// Progress is the ReadingProgress schema of the API. The times are nil if the
// user has never opened the book.
type Progress struct {
	BookID          int64      `json:"book_id"`
	Page            int64      `json:"page"`
	Percentage      float64    `json:"percentage"`
	Status          Status     `json:"status"`
	ClientUpdatedAt *time.Time `json:"client_updated_at"`
	UpdatedAt       *time.Time `json:"updated_at"`
}

// update is a valid ProgressUpdate. It has a position, a status or both.
type update struct {
	position        *position
	status          Status // "" = derive it from the position
	clientUpdatedAt time.Time
}

type position struct {
	page       int64
	percentage float64
}

// errPageRange means that the book has fewer pages.
type errPageRange struct{ pageCount int64 }

func (errPageRange) Error() string { return "page is beyond the end of the book" }

// get returns the stored progress or the default, and the length of the book. The
// error is sql.ErrNoRows if there is no such book for the user.
func get(ctx context.Context, q db.Queryer, userID, bookID int64) (p Progress, pageCount int64, err error) {
	var page sql.NullInt64
	var percentage sql.NullFloat64
	var status sql.NullString
	err = q.QueryRowContext(ctx, `SELECT b.page_count, p.page, p.percentage, p.status, p.client_updated_at, p.updated_at
		FROM books b LEFT JOIN reading_progress p ON p.book_id = b.id AND p.user_id = ? WHERE b.id = ? AND `+access.Visible(access.Viewer(userID), "b.id"), userID, bookID).
		Scan(&pageCount, &page, &percentage, &status, &p.ClientUpdatedAt, &p.UpdatedAt)
	if err != nil {
		return Progress{}, 0, err
	}
	p.BookID, p.Page, p.Percentage, p.Status = bookID, 1, percentage.Float64, Unread
	if page.Valid {
		p.Page, p.Status = page.Int64, Status(status.String)
	}
	return p, pageCount, nil
}

// next returns the state after u, or false and the stored state if that is at
// least as new.
func next(ctx context.Context, q db.Queryer, userID, bookID int64, u update, now time.Time) (Progress, bool, error) {
	p, pageCount, err := get(ctx, q, userID, bookID)
	if err != nil {
		return p, false, err
	}
	if u.position != nil && u.position.page > pageCount {
		return p, false, errPageRange{pageCount}
	}
	if p.ClientUpdatedAt != nil && !u.clientUpdatedAt.After(*p.ClientUpdatedAt) {
		return p, false, nil
	}
	if u.position != nil {
		p.Page, p.Percentage = u.position.page, u.position.percentage
	}
	switch {
	case u.status != "":
		p.Status = u.status
	case p.Status == Finished: // reading it again does not undo this
	case p.Percentage >= finishedPercentage:
		p.Status = Finished
	case p.Percentage > 0:
		p.Status = Reading
	default:
		p.Status = Unread
	}
	p.ClientUpdatedAt, p.UpdatedAt = &u.clientUpdatedAt, &now
	return p, true, nil
}

// save applies u unless the stored state is at least as new. It returns the state
// stored afterwards. The error is sql.ErrNoRows if there is no such book, an
// errPageRange, or auth.ErrNoUser.
func save(ctx context.Context, d *db.DB, log *slog.Logger, userID, bookID int64, u update, now time.Time) (p Progress, applied bool, err error) {
	// The database keeps whole seconds.
	now = now.UTC().Truncate(time.Second)
	u.clientUpdatedAt = u.clientUpdatedAt.UTC().Truncate(time.Second)
	if u.clientUpdatedAt.After(now.Add(maxClockAhead)) {
		u.clientUpdatedAt = now
	}

	// Refused writes need not wait for the write lock.
	if p, applied, err = next(ctx, d.Read(), userID, bookID, u, now); err != nil || !applied {
		return p, false, err
	}
	// A newer write is stored even if the position is the same: its time decides
	// about later writes of other devices.
	err = d.Write(ctx, func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		// Again, now that nobody else can write.
		if p, applied, err = next(ctx, tx, userID, bookID, u, now); err != nil || !applied {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO reading_progress
			(user_id, book_id, page, percentage, status, client_updated_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (user_id, book_id) DO UPDATE SET page = excluded.page, percentage = excluded.percentage,
			status = excluded.status, client_updated_at = excluded.client_updated_at, updated_at = excluded.updated_at`,
			userID, bookID, p.Page, p.Percentage, p.Status, *p.ClientUpdatedAt, *p.UpdatedAt); err != nil {
			return err
		}
		if p.Status == Finished {
			achievement.Finished(ctx, tx, log, userID, bookID)
		}
		return nil
	})
	return p, applied && err == nil, err
}
