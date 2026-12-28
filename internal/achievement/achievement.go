// Package achievement keeps which pages each user has read on which day
// (/api/reading), and works out the streak, the daily goal and the badges from that
// (/api/achievements, PRD D52).
//
// The rules and the reasons are in docs/rancangan-pencapaian.md. The server keeps
// sets of pages, so that the same record can arrive any number of times.
package achievement

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

const (
	maxPage        = 100_000
	maxPages       = 500  // in one record
	maxPagesPerDay = 2000 // of one user, in all books
	maxDaysAgo     = 90
)

// record is a valid ReadingRecord of the API.
type record struct {
	bookID int64
	day    string // YYYY-MM-DD, where the user was
	pages  []int
}

// errPageRange means that the book, which the user can see, has fewer pages.
type errPageRange struct{ pageCount int }

func (errPageRange) Error() string { return "page is beyond the end of the book" }

var errTooManyPages = errors.New("too many pages on one day")

// dayRange returns the first and last day that may be recorded: devices can send
// what was read offline, and it is already tomorrow in the east.
func dayRange(now time.Time) (first, last string) {
	now = now.UTC()
	return now.AddDate(0, 0, -maxDaysAgo).Format(time.DateOnly), now.Add(14 * time.Hour).Format(time.DateOnly)
}

// next returns the pages of that day and book after r, or false if all of them are
// stored already.
func next(ctx context.Context, q db.Queryer, userID int64, r record) (pages []int, changed bool, err error) {
	// The limit is told only to who can see the book. A book that is hidden, deleted
	// or was never there has none, and nothing may differ between the three.
	var pageCount int
	err = q.QueryRowContext(ctx, "SELECT b.page_count FROM books b WHERE b.id = ? AND "+access.Visible(access.Viewer(userID), "b.id"), r.bookID).Scan(&pageCount)
	switch {
	case errors.Is(err, sql.ErrNoRows):
	case err != nil:
		return nil, false, err
	default:
		for _, page := range r.pages {
			if page > pageCount {
				return nil, false, errPageRange{pageCount}
			}
		}
	}

	var ranges string
	err = q.QueryRowContext(ctx, "SELECT pages FROM reading_days WHERE user_id = ? AND day = ? AND book_id = ?", userID, r.day, r.bookID).Scan(&ranges)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	stored, err := parsePages(ranges)
	if err != nil {
		return nil, false, fmt.Errorf("reading_days of user %d, %s, book %d: %w", userID, r.day, r.bookID, err)
	}
	pages = union(stored, r.pages)
	if len(pages) == len(stored) {
		return pages, false, nil
	}

	var others int
	if err := q.QueryRowContext(ctx, "SELECT coalesce(sum(page_count), 0) FROM reading_days WHERE user_id = ? AND day = ? AND book_id <> ?", userID, r.day, r.bookID).Scan(&others); err != nil {
		return nil, false, err
	}
	if others+len(pages) > maxPagesPerDay {
		return nil, false, errTooManyPages
	}
	return pages, true, nil
}

// save adds r to what the current user has read, and stores what that achieves. The error is an errPageRange,
// errTooManyPages or auth.ErrNoUser.
func save(ctx context.Context, d *db.DB, log *slog.Logger, userID int64, r record) error {
	// What is there already, or refused, need not wait for the write lock.
	if _, changed, err := next(ctx, d.Read(), userID, r); err != nil || !changed {
		return err
	}
	return d.Write(ctx, func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		// Again, now that nobody else can write.
		pages, changed, err := next(ctx, tx, userID, r)
		if err != nil || !changed {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO reading_days (user_id, day, book_id, pages, page_count) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (user_id, day, book_id) DO UPDATE SET pages = excluded.pages, page_count = excluded.page_count`,
			userID, r.day, r.bookID, formatPages(pages), len(pages)); err != nil {
			return err
		}
		// Only this book can be finished by the record, and all other writers wait.
		tryEvaluate(ctx, tx, log, userID, func() error { return evaluate(ctx, tx, userID, r.bookID) })
		return nil
	})
}
