package catalog

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Book is the schema Book of the API contract: a card in the catalog.
type Book struct {
	ID            int64    `json:"id"`
	Title         string   `json:"title"`
	Authors       []string `json:"authors"`
	Tags          []string `json:"tags"`
	Series        *string  `json:"series"`
	SeriesIndex   *float64 `json:"series_index"`
	Language      string   `json:"language"`
	PublishedYear *int64   `json:"published_year"`
	PageCount     int64    `json:"page_count"`
	// DownloadAllowed is for readers. Admins may always download.
	DownloadAllowed bool      `json:"download_allowed"`
	IsPrivate       bool      `json:"is_private"` // see package access
	CoverURL        *string   `json:"cover_url"`
	Progress        *Progress `json:"progress"` // of the current user; nil = never opened
	CreatedAt       time.Time `json:"created_at"`
	UpdatedAt       time.Time `json:"updated_at"`
}

// Progress is the schema ReadingProgress of the API contract.
type Progress struct {
	BookID          int64      `json:"book_id"`
	Page            int64      `json:"page"`
	Percentage      float64    `json:"percentage"`
	Status          string     `json:"status"`
	ClientUpdatedAt time.Time  `json:"client_updated_at"`
	UpdatedAt       *time.Time `json:"updated_at"`
}

// CoverURL returns the API URL of a book's cover, or nil if it has none. The
// version in it changes with the storage key, which is new for every cover.
func CoverURL(bookID int64, coverKey string) *string {
	if coverKey == "" {
		return nil
	}
	sum := sha256.Sum256([]byte(coverKey))
	u := fmt.Sprintf("/api/books/%d/cover?v=%s", bookID, hex.EncodeToString(sum[:8]))
	return &u
}

// Books returns the books with these ids, in this order, with the progress of
// the user. Ids that do not exist for the viewer are left out.
func Books(ctx context.Context, tx db.Queryer, viewer access.Viewer, userID int64, ids []int64) ([]Book, error) {
	if len(ids) == 0 {
		return []Book{}, nil
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	found := make(map[int64]*Book, len(ids))
	err = each(ctx, tx, func(rows *sql.Rows) error {
		b := Book{Authors: []string{}, Tags: []string{}}
		var coverKey string
		var page sql.NullInt64
		var percentage sql.NullFloat64
		var status sql.NullString
		var clientUpdated, updated sql.NullTime
		err := rows.Scan(&b.ID, &b.Title, &b.Series, &b.SeriesIndex, &b.Language, &b.PublishedYear, &b.PageCount, &b.DownloadAllowed, &b.IsPrivate, &coverKey,
			&b.CreatedAt, &b.UpdatedAt, &page, &percentage, &status, &clientUpdated, &updated)
		if err != nil {
			return err
		}
		b.CoverURL = CoverURL(b.ID, coverKey)
		if page.Valid {
			b.Progress = &Progress{b.ID, page.Int64, percentage.Float64, status.String, clientUpdated.Time, nil}
			if updated.Valid {
				b.Progress.UpdatedAt = &updated.Time
			}
		}
		found[b.ID] = &b
		return nil
	}, `SELECT b.id, b.title, nullif(b.series, ''), b.series_index, coalesce(b.language, ''), b.published_year, b.page_count, b.download_allowed, b.is_private, coalesce(b.cover_key, ''),
			b.created_at, b.updated_at, p.page, p.percentage, p.status, p.client_updated_at, p.updated_at
		FROM books b LEFT JOIN reading_progress p ON p.book_id = b.id AND p.user_id = ?
		WHERE b.id IN (SELECT value FROM json_each(?)) AND `+access.Visible(viewer, "b.id"), userID, string(list))
	if err != nil {
		return nil, err
	}

	err = eachName(ctx, tx, authorsOfBooks, string(list), func(id int64, name string) {
		if b := found[id]; b != nil {
			b.Authors = append(b.Authors, name)
		}
	})
	if err != nil {
		return nil, err
	}
	err = eachName(ctx, tx, tagsOfBooks, string(list), func(id int64, name string) {
		if b := found[id]; b != nil {
			b.Tags = append(b.Tags, name)
		}
	})
	if err != nil {
		return nil, err
	}

	books := make([]Book, 0, len(ids))
	for _, id := range ids {
		if b := found[id]; b != nil {
			books = append(books, *b)
		}
	}
	return books, nil
}

// Queries for eachName.
const (
	// book_authors has no position column: the order of insertion is the order
	// in which the names were entered.
	authorsOfBooks = `SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
		WHERE ba.book_id IN (SELECT value FROM json_each(?)) ORDER BY ba.rowid`
	tagsOfBooks = `SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
		WHERE bt.book_id IN (SELECT value FROM json_each(?)) ORDER BY t.name COLLATE NOCASE, t.id`
)

// eachName calls fn with the names of the books whose ids are in a JSON array.
func eachName(ctx context.Context, tx db.Queryer, query, ids string, fn func(bookID int64, name string)) error {
	return each(ctx, tx, func(rows *sql.Rows) error {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			return err
		}
		fn(id, name)
		return nil
	}, query, ids)
}

// ContinueReading returns the books that the user is reading, latest first.
func ContinueReading(ctx context.Context, tx db.Queryer, userID int64, limit int) ([]Book, error) {
	var ids []int64
	err := each(ctx, tx, func(rows *sql.Rows) error {
		var id int64
		err := rows.Scan(&id)
		ids = append(ids, id)
		return err
	}, "SELECT book_id FROM reading_progress WHERE user_id = ? AND status = 'reading' AND "+access.Visible(access.Viewer(userID), "book_id")+" ORDER BY updated_at DESC, book_id DESC LIMIT ?", userID, limit)
	if err != nil {
		return nil, err
	}
	return Books(ctx, tx, access.Viewer(userID), userID, ids)
}
