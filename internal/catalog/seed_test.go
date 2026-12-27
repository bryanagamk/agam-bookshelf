package catalog

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"math/rand/v2"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// testBook is a book to insert. Zero fields get defaults.
type testBook struct {
	Title, Description, Series, CoverKey string
	Publisher, Language                  string
	Authors, Tags                        []string
	SeriesIndex                          any
	Created                              time.Time
}

var testTime = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// addBooks inserts books the way AB-015 will, and returns their ids.
func addBooks(t testing.TB, d *db.DB, books ...testBook) []int64 {
	t.Helper()
	ctx := context.Background()
	ids := make([]int64, len(books))
	err := d.Write(ctx, func(tx *sql.Tx) error {
		for i, b := range books {
			if b.Created.IsZero() {
				b.Created = testTime
			}
			res, err := tx.ExecContext(ctx, `INSERT INTO books (title, description, series, series_index, storage_key, file_size_bytes, file_sha256, page_count,
				cover_key, publisher, language, authors_text, tags_text, created_at, updated_at)
				VALUES (?, ?, ?, ?, 'pdf', 1, lower(hex(randomblob(32))), 100, ?, ?, ?, ?, ?, ?, ?)`,
				b.Title, b.Description, b.Series, b.SeriesIndex, b.CoverKey, b.Publisher, cmp.Or(b.Language, "id"), strings.Join(b.Authors, ", "), strings.Join(b.Tags, ", "), b.Created, b.Created)
			if err != nil {
				return err
			}
			id, err := res.LastInsertId()
			if err != nil {
				return err
			}
			ids[i] = id
			if err := db.BooksFTS.Insert(ctx, tx, id); err != nil {
				return err
			}
			for table, names := range map[string][]string{"author": b.Authors, "tag": b.Tags} {
				for _, name := range names {
					if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO "+table+"s (name) VALUES (?)", name); err != nil {
						return err
					}
					if _, err := tx.ExecContext(ctx, fmt.Sprintf("INSERT INTO book_%[1]ss (book_id, %[1]s_id) SELECT ?, id FROM %[1]ss WHERE name = ?", table), id, name); err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return ids
}

// exec runs a write that does not touch indexed text.
func exec(t testing.TB, d *db.DB, query string, args ...any) {
	t.Helper()
	ctx := context.Background()
	if err := d.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, query, args...)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func addUser(t testing.TB, d *db.DB, id int64) {
	t.Helper()
	exec(t, d, "INSERT INTO users (id, email, password_hash) VALUES (?, ?, '')", id, fmt.Sprintf("u%d@example.com", id))
}

func setProgress(t testing.TB, d *db.DB, userID, bookID int64, status string, updated any) {
	t.Helper()
	exec(t, d, `INSERT OR REPLACE INTO reading_progress (user_id, book_id, page, percentage, status, client_updated_at, updated_at)
		VALUES (?, ?, 7, 7.5, ?, ?, ?)`, userID, bookID, status, testTime, updated)
}

// seedLibrary fills d with n books made of random words with a natural (Zipf)
// frequency, and with progress for user 1 on every tenth book.
func seedLibrary(t testing.TB, d *db.DB, n int) {
	t.Helper()
	r := rand.New(rand.NewPCG(1, 2))
	syllables := strings.Fields("a an ar ba be bi bu ca da di do e en ga ha i in ja ka ke ki ko la li lu ma me mi mu na ni nya o pa pe pi ra re ri ru sa se si su ta te ti tu u wa ya")
	vocabulary := make([]string, 8000)
	for i := range vocabulary {
		for range 2 + r.IntN(3) {
			vocabulary[i] += syllables[r.IntN(len(syllables))]
		}
	}
	zipf := rand.NewZipf(r, 1.1, 5, uint64(len(vocabulary)-1))
	words := func(n int) string {
		w := make([]string, n)
		for i := range w {
			w[i] = vocabulary[zipf.Uint64()]
		}
		return strings.Join(w, " ")
	}
	books := make([]testBook, n)
	for i := range books {
		b := testBook{
			Title:       words(2 + r.IntN(6)),
			Description: words(40 + r.IntN(80)),
			Authors:     []string{fmt.Sprintf("%s %d", vocabulary[r.IntN(500)], r.IntN(4))},
			Tags:        []string{vocabulary[r.IntN(100)], vocabulary[100+r.IntN(100)]},
			Publisher:   "Penerbit " + vocabulary[i%17*(i%23)],
			Language:    []string{"id", "id", "id", "en", "id", "id", "en", "id", "id", "id"}[i%10],
			CoverKey:    "c",
			Created:     testTime.Add(time.Duration(i/3) * time.Minute),
		}
		if i%4 == 0 {
			b.Series = "Seri " + vocabulary[r.IntN(500)]
			b.SeriesIndex = float64(i%31) / 2
		}
		if i%1000 == 0 {
			b.Language = "jv"
		}
		books[i] = b
	}
	addBooks(t, d, books...)
	addUser(t, d, 1)
	exec(t, d, `INSERT INTO reading_progress (user_id, book_id, page, percentage, status, client_updated_at, updated_at)
		SELECT 1, id, 7, 7, 'reading', created_at, created_at FROM books WHERE id % 10 = 0`)
}
