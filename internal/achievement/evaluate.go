package achievement

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// The ids of the badges.
const (
	firstBook = "first_book"
	streak7   = "streak_7"
	pages1000 = "pages_1000"
	oneSeries = "series"
	streak30  = "streak_30"
	streak100 = "streak_100"
)

// badges has all of them in the order of the API. The target of oneSeries is the
// number of books in the series.
var badges = []struct {
	id     string
	target int
}{{firstBook, 1}, {streak7, 7}, {pages1000, 1000}, {oneSeries, 0}, {streak30, 30}, {streak100, 100}}

// finish is a book that was read to the end.
type finish struct {
	bookID int64
	day    string        // the last one with reading in this book
	days   sql.NullInt64 // from the first one to that; NULL if the book was begun before days were recorded
}

// newFinishes returns the books that are finished by now but not marked so in
// book_reads: the status is finished, and at least half of the pages were read. So a
// jump to the last page, or choosing the status, is not enough. With a bookID other
// than 0 it looks only at that book.
//
// Books that the user cannot see are left for when they come back: their length is
// nothing that the answers may depend on.
func newFinishes(ctx context.Context, q db.Queryer, userID, bookID int64) ([]finish, error) {
	type book struct {
		read        []bool // by page, from 0
		count       int
		begunBefore bool
		first, last string
	}
	books := map[int64]*book{}
	ids := []int64{}
	err := each(ctx, q, func(rows *sql.Rows) error {
		var id int64
		var pageCount, before int
		if err := rows.Scan(&id, &pageCount, &before); err != nil {
			return err
		}
		b := &book{read: make([]bool, max(pageCount, 0)), begunBefore: before > 1}
		b.count = min(before, len(b.read))
		for i := range b.count {
			b.read[i] = true
		}
		books[id], ids = b, append(ids, id)
		return nil
	}, `SELECT p.book_id, b.page_count, coalesce(r.pages_before, 0)
		FROM reading_progress p JOIN books b ON b.id = p.book_id LEFT JOIN book_reads r ON r.user_id = p.user_id AND r.book_id = p.book_id
		WHERE p.user_id = ?1 AND p.status = 'finished' AND r.finished_day IS NULL AND (?2 = 0 OR p.book_id = ?2) AND `+access.Visible(access.Viewer(userID), "b.id")+`
		ORDER BY p.book_id`, userID, bookID)
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	err = each(ctx, q, func(rows *sql.Rows) error {
		var id int64
		var day, ranges string
		if err := rows.Scan(&id, &day, &ranges); err != nil {
			return err
		}
		pages, err := parsePages(ranges)
		if err != nil {
			return fmt.Errorf("reading_days of user %d, %s, book %d: %w", userID, day, id, err)
		}
		b := books[id]
		// Pages beyond the end can be stored while the user does not see the book.
		if pages[0] > len(b.read) {
			return nil
		}
		if b.first == "" {
			b.first = day
		}
		b.last = day
		for _, page := range pages {
			if page <= len(b.read) && !b.read[page-1] {
				b.read[page-1] = true
				b.count++
			}
		}
		return nil
	}, "SELECT book_id, day, pages FROM reading_days WHERE user_id = ? AND book_id IN (SELECT value FROM json_each(?)) ORDER BY day", userID, string(list))
	if err != nil {
		return nil, err
	}
	var finishes []finish
	for _, id := range ids {
		b := books[id]
		if b.last == "" || 2*b.count < len(b.read) {
			continue
		}
		f := finish{bookID: id, day: b.last}
		if !b.begunBefore {
			first, err := dayNumber(b.first)
			if err != nil {
				return nil, err
			}
			last, err := dayNumber(b.last)
			if err != nil {
				return nil, err
			}
			f.days = sql.NullInt64{Int64: int64(last - first + 1), Valid: true}
		}
		finishes = append(finishes, f)
	}
	return finishes, nil
}

// history is on which days the user has read, in ascending order, and how much.
type history struct{ days, pages []int }

func loadHistory(ctx context.Context, q db.Queryer, userID int64) (h history, err error) {
	err = each(ctx, q, func(rows *sql.Rows) error {
		var day string
		var pages int
		if err := rows.Scan(&day, &pages); err != nil {
			return err
		}
		n, err := dayNumber(day)
		h.days, h.pages = append(h.days, n), append(h.pages, pages)
		return err
	}, "SELECT day, sum(page_count) FROM reading_days WHERE user_id = ? GROUP BY day ORDER BY day", userID)
	return h, err
}

// series is the one that the badge is about: a completed one, the first that was, or
// else the one that lacks the fewest books.
type series struct {
	name            string
	books, finished int
	completed       string // day, or "" if books are left
}

// loadSeries returns nil if the user sees no series of at least two books.
func loadSeries(ctx context.Context, q db.Queryer, userID int64) (*series, error) {
	var found *series
	err := each(ctx, q, func(rows *sql.Rows) error {
		found = &series{}
		return rows.Scan(&found.name, &found.books, &found.finished, &found.completed)
	}, `SELECT b.series, count(*) AS books, count(r.finished_day) AS finished, iif(count(*) = count(r.finished_day), max(r.finished_day), '') AS completed
		FROM books b LEFT JOIN book_reads r ON r.user_id = ? AND r.book_id = b.id
		WHERE b.series <> '' AND `+access.Visible(access.Viewer(userID), "b.id")+`
		GROUP BY b.series HAVING books > 1 ORDER BY books - finished, completed, finished DESC, b.series LIMIT 1`, userID)
	return found, err
}

// earnedBadges returns the days of all badges: the stored ones, and those whose
// condition is met by now. added are the ids of the latter.
//
// The day is the one on which the condition was met, not the one on which the
// server got to know.
func earnedBadges(ctx context.Context, q db.Queryer, userID int64, h history, s streaks, ser *series) (earned map[string]string, added []string, err error) {
	earned = map[string]string{}
	if err := each(ctx, q, func(rows *sql.Rows) error {
		var id, day string
		err := rows.Scan(&id, &day)
		earned[id] = day
		return err
	}, "SELECT badge, day FROM badges WHERE user_id = ?", userID); err != nil {
		return nil, nil, err
	}
	for _, badge := range badges {
		if _, ok := earned[badge.id]; ok {
			continue
		}
		var day string
		switch badge.id {
		case firstBook:
			if err := q.QueryRowContext(ctx, "SELECT coalesce(min(finished_day), '') FROM book_reads WHERE user_id = ?", userID).Scan(&day); err != nil {
				return nil, nil, err
			}
		case pages1000:
			sum := 0
			for i, pages := range h.pages {
				if sum += pages; sum >= badge.target {
					day = dayString(h.days[i])
					break
				}
			}
		case oneSeries:
			if ser != nil {
				day = ser.completed
			}
		default:
			if len(s.reached) >= badge.target {
				day = dayString(s.reached[badge.target-1])
			}
		}
		if day != "" {
			earned[badge.id], added = day, append(added, badge.id)
		}
	}
	return earned, added, nil
}

// evaluate stores which books the user has finished by now and which badges are
// earned. Nothing that it has stored changes later. With a bookID other than 0 it looks
// only at that book for a new finish, but always at all badges.
func evaluate(ctx context.Context, tx *sql.Tx, userID, bookID int64) error {
	if _, err := markFinishes(ctx, tx, userID, bookID); err != nil {
		return err
	}
	return addBadges(ctx, tx, userID)
}

// markFinishes stores the newFinishes and returns how many there are.
func markFinishes(ctx context.Context, tx *sql.Tx, userID, bookID int64) (int, error) {
	finishes, err := newFinishes(ctx, tx, userID, bookID)
	if err != nil {
		return 0, err
	}
	for _, f := range finishes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO book_reads (user_id, book_id, finished_day, days) VALUES (?, ?, ?, ?)
			ON CONFLICT (user_id, book_id) DO UPDATE SET finished_day = excluded.finished_day, days = excluded.days WHERE finished_day IS NULL`,
			userID, f.bookID, f.day, f.days); err != nil {
			return 0, err
		}
	}
	return len(finishes), nil
}

// addBadges stores the badges that are earned by now.
func addBadges(ctx context.Context, tx *sql.Tx, userID int64) error {
	h, err := loadHistory(ctx, tx, userID)
	if err != nil {
		return err
	}
	ser, err := loadSeries(ctx, tx, userID)
	if err != nil {
		return err
	}
	earned, added, err := earnedBadges(ctx, tx, userID, h, computeStreaks(h.days, 0), ser)
	if err != nil {
		return err
	}
	for _, id := range added {
		if _, err := tx.ExecContext(ctx, "INSERT INTO badges (user_id, badge, day) VALUES (?, ?, ?)", userID, id, earned[id]); err != nil {
			return err
		}
	}
	return nil
}

// tryEvaluate runs fn in a transaction that stores something else, which must not
// fail with it. Whatever is missing then, the next getAchievements adds.
func tryEvaluate(ctx context.Context, tx *sql.Tx, log *slog.Logger, userID int64, fn func() error) {
	if err := db.Savepoint(ctx, tx, fn); err != nil && ctx.Err() == nil {
		log.ErrorContext(ctx, "achievements were not evaluated", "user_id", userID, "err", err)
	}
}

// Finished is for package progress to call after it stored the status finished: what
// was read of the book can be there already. If that is no new finish, no badge can be
// new either.
func Finished(ctx context.Context, tx *sql.Tx, log *slog.Logger, userID, bookID int64) {
	tryEvaluate(ctx, tx, log, userID, func() error {
		if n, err := markFinishes(ctx, tx, userID, bookID); err != nil || n == 0 {
			return err
		}
		return addBadges(ctx, tx, userID)
	})
}

// each calls fn for every row.
func each(ctx context.Context, q db.Queryer, fn func(*sql.Rows) error, query string, args ...any) error {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := fn(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}
