package achievement

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// goals are the pages per day that a user can choose from.
var goals = []int{5, 10, 20, 30, 50}

// maxDaysSinceFinish is how old a finished book may be to be celebrated: what was
// read offline can arrive much later.
const maxDaysSinceFinish = 7

// todayRange returns the first and last date that it is now anywhere.
func todayRange(now time.Time) (first, last string) {
	now = now.UTC()
	return now.Add(-12 * time.Hour).Format(time.DateOnly), now.Add(14 * time.Hour).Format(time.DateOnly)
}

// achievements is the schema Achievements of the API.
type achievements struct {
	Today          string         `json:"today"`
	Goal           int            `json:"goal"`
	PagesToday     int            `json:"pages_today"`
	GoalCelebrated bool           `json:"goal_celebrated"`
	Streak         int            `json:"streak"`
	LongestStreak  int            `json:"longest_streak"`
	Week           [7]string      `json:"week"`
	Badges         []badgeState   `json:"badges"`
	NextBadge      *string        `json:"next_badge"`
	Series         *badgeSeries   `json:"series"`
	Finished       *finishedState `json:"finished"`
}

type badgeState struct {
	ID       string  `json:"id"`
	EarnedOn *string `json:"earned_on"`
	Current  int     `json:"current"`
	Target   *int    `json:"target"` // nil if there is no series for the badge
}

type badgeSeries struct {
	Name     string    `json:"name"`
	NextBook titleOnly `json:"next_book"`
}

type titleOnly struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

type finishedState struct {
	Book         catalog.Book  `json:"book"`
	Days         *int          `json:"days"`
	NextInSeries *catalog.Book `json:"next_in_series"`
}

// get returns the achievements of the current user, for whom it is today. It writes
// only if something was reached that is not stored yet: that of a user from before
// there were achievements, or after a change of a series. If that fails, the answer
// is what was worked out, and the next request tries again. The error can be
// auth.ErrNoUser.
func get(ctx context.Context, d *db.DB, log *slog.Logger, userID int64, today string) (a achievements, err error) {
	var missing bool
	read := func(tx *sql.Tx) (err error) {
		a, missing, err = load(ctx, tx, userID, today)
		return err
	}
	if err := d.View(ctx, read); err != nil || !missing {
		return a, err
	}
	if err := d.Write(ctx, func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		return evaluate(ctx, tx, userID, 0)
	}); err != nil {
		if errors.Is(err, auth.ErrNoUser) || ctx.Err() != nil {
			return a, err
		}
		log.ErrorContext(ctx, "achievements were not stored", "user_id", userID, "err", err)
		return a, nil
	}
	return a, d.View(ctx, read)
}

// load reads everything of one snapshot. missing means that evaluate has something to
// store.
func load(ctx context.Context, q db.Queryer, userID int64, today string) (a achievements, missing bool, err error) {
	a.Today = today
	var celebratedDay string
	err = q.QueryRowContext(ctx, "SELECT reading_goal, coalesce(goal_celebrated_day, '') FROM users WHERE id = ?", userID).Scan(&a.Goal, &celebratedDay)
	if errors.Is(err, sql.ErrNoRows) {
		err = auth.ErrNoUser
	}
	if err != nil {
		return a, false, err
	}
	a.GoalCelebrated = celebratedDay >= today // later after a flight to the west

	finishes, err := newFinishes(ctx, q, userID, 0)
	if err != nil {
		return a, false, err
	}
	h, err := loadHistory(ctx, q, userID)
	if err != nil {
		return a, false, err
	}
	now, err := dayNumber(today)
	if err != nil {
		return a, false, err
	}
	if i, ok := slices.BinarySearch(h.days, now); ok {
		a.PagesToday = h.pages[i]
	}
	s := computeStreaks(h.days, now)
	a.Streak, a.LongestStreak, a.Week = s.current, len(s.reached), s.week(h.days, now)

	ser, err := loadSeries(ctx, q, userID)
	if err != nil {
		return a, false, err
	}
	earned, added, err := earnedBadges(ctx, q, userID, h, s, ser)
	if err != nil {
		return a, false, err
	}
	a.setBadges(earned, h, ser)
	if _, ok := earned[oneSeries]; !ok && ser != nil {
		a.Series = &badgeSeries{Name: ser.name}
		if err := q.QueryRowContext(ctx, `SELECT b.id, b.title FROM books b LEFT JOIN book_reads r ON r.user_id = ? AND r.book_id = b.id
			WHERE b.series = ? AND r.finished_day IS NULL AND `+access.Visible(access.Viewer(userID), "b.id")+`
			ORDER BY `+catalog.InSeriesOrder+" LIMIT 1", userID, ser.name).Scan(&a.Series.NextBook.ID, &a.Series.NextBook.Title); err != nil {
			return a, false, err
		}
	}
	a.Finished, err = loadFinished(ctx, q, userID, dayString(now-maxDaysSinceFinish))
	return a, len(finishes) > 0 || len(added) > 0, err
}

func (a *achievements) setBadges(earned map[string]string, h history, ser *series) {
	pages := 0
	for _, n := range h.pages {
		pages += n
	}
	var next *badgeState
	a.Badges = make([]badgeState, len(badges))
	for i, badge := range badges {
		b := &a.Badges[i]
		b.ID, b.Target = badge.id, &badge.target
		day, ok := earned[badge.id]
		if ok {
			b.EarnedOn, b.Current = &day, badge.target
			if badge.id == oneSeries { // how many books it had is not stored
				b.Current, b.Target = 1, new(int)
				*b.Target = 1
			}
			continue
		}
		switch badge.id {
		case firstBook: // 0
		case pages1000:
			b.Current = pages
		case oneSeries:
			b.Target = nil
			if ser != nil {
				b.Current, b.Target = ser.finished, &ser.books
			}
		default:
			b.Current = a.Streak
		}
		if next == nil || b.nearerThan(*next) {
			next = b
		}
	}
	if next != nil {
		a.NextBadge = &next.ID
	}
}

// nearerThan compares the parts that are done. A badge that cannot be earned for now is
// the farthest.
func (b badgeState) nearerThan(other badgeState) bool {
	if b.Target == nil || other.Target == nil {
		return b.Target != nil
	}
	return b.Current**other.Target > other.Current**b.Target
}

// loadFinished returns the book finished last that waits for its celebration, or nil.
func loadFinished(ctx context.Context, q db.Queryer, userID int64, since string) (*finishedState, error) {
	viewer := access.Viewer(userID)
	var id int64
	var f finishedState
	err := q.QueryRowContext(ctx, "SELECT r.book_id, r.days FROM book_reads r JOIN books b ON b.id = r.book_id WHERE r.user_id = ? AND r.celebrated = 0 AND r.finished_day >= ? AND "+
		access.Visible(viewer, "b.id")+" ORDER BY r.finished_day DESC, r.book_id DESC LIMIT 1", userID, since).Scan(&id, &f.Days)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil //nolint:nilnil // there is none
	}
	if err != nil {
		return nil, err
	}
	ids := []int64{id}

	// The next one is as in "Lanjutkan seri": the first after it whose status is not
	// finished.
	after := false
	err = each(ctx, q, func(rows *sql.Rows) error {
		var other int64
		var finished bool
		if err := rows.Scan(&other, &finished); err != nil {
			return err
		}
		if after && !finished && len(ids) == 1 {
			ids = append(ids, other)
		}
		after = after || other == id
		return nil
	}, `SELECT b.id, p.status IS 'finished' FROM books b LEFT JOIN reading_progress p ON p.user_id = ? AND p.book_id = b.id
		WHERE b.series <> '' AND b.series = (SELECT series FROM books WHERE id = ?) AND `+access.Visible(viewer, "b.id")+" ORDER BY "+catalog.InSeriesOrder, userID, id)
	if err != nil {
		return nil, err
	}
	books, err := catalog.Books(ctx, q, viewer, userID, ids)
	if err != nil {
		return nil, err
	}
	f.Book = books[0] // there: it was read in the same transaction
	if len(books) > 1 {
		f.NextInSeries = &books[1]
	}
	return &f, nil
}

// update stores what is in b. Marks of celebrations are never taken back, so that they
// can arrive in any order and more than once.
func update(ctx context.Context, d *db.DB, userID int64, b updateBody) error {
	return d.Write(ctx, func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		if b.Goal != nil {
			if _, err := tx.ExecContext(ctx, "UPDATE users SET reading_goal = ? WHERE id = ?", *b.Goal, userID); err != nil {
				return err
			}
		}
		if b.GoalCelebratedOn != nil {
			if _, err := tx.ExecContext(ctx, "UPDATE users SET goal_celebrated_day = ?1 WHERE id = ?2 AND coalesce(goal_celebrated_day, '') < ?1", *b.GoalCelebratedOn, userID); err != nil {
				return err
			}
		}
		if b.CelebratedBookID != nil {
			// Any other book is ignored without a word: the answer must not tell what it is.
			if _, err := tx.ExecContext(ctx, "UPDATE book_reads SET celebrated = 1 WHERE user_id = ? AND book_id = ? AND finished_day IS NOT NULL AND celebrated = 0", userID, *b.CelebratedBookID); err != nil {
				return err
			}
		}
		return nil
	})
}
