// Package review serves what users think of the books: a rating and an optional
// comment (/api/books/{bookId}/reviews, /api/reviews).
//
// Every user reads all reviews. Readers and contributors write one per book;
// admins write none, but may delete those of others.
package review

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

const (
	maxRating  = 5
	maxComment = 2000 // characters
)

var (
	errForbidden = errors.New("not allowed for this user")
	errCursor    = errors.New("invalid cursor")
)

// Review is the Review schema of the API.
type Review struct {
	ID        int64     `json:"id"`
	BookID    int64     `json:"book_id"`
	Owner     Owner     `json:"owner"`
	Rating    int64     `json:"rating"`
	Comment   string    `json:"comment"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Owner is the UserRef schema of the API.
type Owner struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"display_name"`
}

// Summary is the ReviewSummary schema of the API.
type Summary struct {
	Average      *float64         `json:"average"` // nil without reviews
	Count        int64            `json:"count"`
	RatingCounts [maxRating]int64 `json:"rating_counts"` // of 1 star first
}

// Page is the ReviewPage schema of the API.
type Page struct {
	Summary    Summary  `json:"summary"`
	Mine       *Review  `json:"mine"`
	Items      []Review `json:"items"`
	NextCursor *string  `json:"next_cursor"`
}

const selectReviews = `SELECT r.id, r.book_id, u.id, u.display_name, r.rating, r.comment, r.created_at, r.updated_at
	FROM reviews r JOIN users u ON u.id = r.user_id `

func scan(row interface{ Scan(...any) error }) (r Review, err error) {
	err = row.Scan(&r.ID, &r.BookID, &r.Owner.ID, &r.Owner.DisplayName, &r.Rating, &r.Comment, &r.CreatedAt, &r.UpdatedAt)
	return r, err
}

// ofUser returns sql.ErrNoRows if the user has not reviewed the book.
func ofUser(ctx context.Context, tx *sql.Tx, userID, bookID int64) (Review, error) {
	return scan(tx.QueryRowContext(ctx, selectReviews+"WHERE r.user_id = ? AND r.book_id = ?", userID, bookID))
}

// load returns a page of the reviews of a book, newest first. The error is
// sql.ErrNoRows if there is no such book, or errCursor.
func load(ctx context.Context, tx *sql.Tx, userID, bookID int64, cursor string, limit int) (Page, error) {
	p := Page{Items: []Review{}}
	if err := access.CheckBook(ctx, tx, access.Viewer(userID), bookID); err != nil {
		return p, err
	}
	before, err := decodeCursor(cursor, bookID)
	if err != nil {
		return p, err
	}
	if p.Summary, err = summarize(ctx, tx, bookID); err != nil {
		return p, err
	}
	mine, err := ofUser(ctx, tx, userID, bookID)
	switch {
	case err == nil:
		p.Mine = &mine
	case !errors.Is(err, sql.ErrNoRows):
		return p, err
	}
	rows, err := tx.QueryContext(ctx, selectReviews+"WHERE r.book_id = ? AND r.id < ? ORDER BY r.id DESC LIMIT ?", bookID, before, limit+1)
	if err != nil {
		return p, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		r, err := scan(rows)
		if err != nil {
			return p, err
		}
		p.Items = append(p.Items, r)
	}
	if len(p.Items) > limit {
		p.Items = p.Items[:limit]
		next := encodeCursor(bookID, p.Items[limit-1].ID)
		p.NextCursor = &next
	}
	return p, rows.Err()
}

func summarize(ctx context.Context, tx *sql.Tx, bookID int64) (s Summary, err error) {
	rows, err := tx.QueryContext(ctx, "SELECT rating, count(*) FROM reviews WHERE book_id = ? GROUP BY rating", bookID)
	if err != nil {
		return s, err
	}
	defer func() { _ = rows.Close() }()
	var sum int64
	for rows.Next() {
		var rating, n int64
		if err := rows.Scan(&rating, &n); err != nil {
			return s, err
		}
		s.RatingCounts[rating-1] = n
		s.Count += n
		sum += rating * n
	}
	if s.Count > 0 {
		average := math.Round(float64(sum)/float64(s.Count)*100) / 100
		s.Average = &average
	}
	return s, rows.Err()
}

// save creates the review of the user, or replaces the one that is there. The
// error is errForbidden for admins, or sql.ErrNoRows if there is no such book.
func save(ctx context.Context, tx *sql.Tx, userID, bookID, rating int64, comment string) (r Review, created bool, err error) {
	switch admin, err := isAdmin(ctx, tx, userID); {
	case err != nil:
		return r, false, err
	case admin:
		return r, false, errForbidden
	}
	if err := access.CheckBook(ctx, tx, access.Viewer(userID), bookID); err != nil {
		return r, false, err
	}
	_, err = ofUser(ctx, tx, userID, bookID)
	if created = errors.Is(err, sql.ErrNoRows); err != nil && !created {
		return r, false, err
	}
	// Saving the same again is no change.
	if _, err = tx.ExecContext(ctx, `INSERT INTO reviews (user_id, book_id, rating, comment) VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id, book_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment, updated_at = CURRENT_TIMESTAMP
			WHERE rating <> excluded.rating OR comment <> excluded.comment`, userID, bookID, rating, comment); err != nil {
		return r, false, err
	}
	r, err = ofUser(ctx, tx, userID, bookID)
	return r, created, err
}

// remove deletes a review of the user, or any if the user is an admin, and
// returns what it was. Others get errForbidden, because they can see it,
// or sql.ErrNoRows if they cannot see the book.
func remove(ctx context.Context, tx *sql.Tx, userID, id int64) (Review, error) {
	r, err := scan(tx.QueryRowContext(ctx, selectReviews+"WHERE r.id = ?", id))
	if err != nil {
		return r, err
	}
	if err := access.CheckBook(ctx, tx, access.Viewer(userID), r.BookID); err != nil {
		return r, err
	}
	if r.Owner.ID != userID {
		admin, err := isAdmin(ctx, tx, userID)
		if err != nil {
			return r, err
		}
		if !admin {
			return r, errForbidden
		}
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM reviews WHERE id = ?", id)
	return r, err
}

// isAdmin reads the role again: it may have changed since the request was
// authenticated. The user must exist, see checked.
func isAdmin(ctx context.Context, tx *sql.Tx, userID int64) (bool, error) {
	var role auth.Role
	err := tx.QueryRowContext(ctx, "SELECT role FROM users WHERE id = ?", userID).Scan(&role)
	return role == auth.RoleAdmin, err
}

// cleanComment returns the comment as it is stored: without the characters that
// names may not have either, except line breaks, and without space around it.
func cleanComment(s string) string {
	s = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u2028", "\n", "\u2029", "\n").Replace(s)
	lines := strings.Split(s, "\n")
	for i, line := range lines {
		lines[i] = textline.Repair(line)
	}
	s = strings.TrimSpace(strings.Join(lines, "\n"))
	if !strings.ContainsFunc(s, textline.Visible) {
		return ""
	}
	return s
}

// A cursor is the last review of a page. It names the book, because it is only
// valid for that.
const cursorFormat = "%d.%d"

func encodeCursor(bookID, id int64) string {
	return base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, cursorFormat, bookID, id))
}

// decodeCursor returns the id that the reviews of the page must be below.
func decodeCursor(s string, bookID int64) (before int64, err error) {
	if s == "" {
		return math.MaxInt64, nil
	}
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return 0, errCursor
	}
	var book int64
	if _, err := fmt.Sscanf(string(b), cursorFormat, &book, &before); err != nil || encodeCursor(bookID, before) != s {
		return 0, errCursor
	}
	return before, nil
}
