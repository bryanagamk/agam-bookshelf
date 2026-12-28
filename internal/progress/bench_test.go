package progress

import (
	"context"
	"database/sql"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// BenchmarkSave saves a position in a library of 5,000 books in 1,000 series, for a user
// who has read in two books on each of 3,650 days. "reading" does without package
// achievement.
func BenchmarkSave(b *testing.B) {
	for _, c := range []struct{ name, status, setup string }{
		{"reading", "reading", "SELECT 1"},
		{"finished", "finished", "INSERT INTO book_reads (user_id, book_id, finished_day) VALUES (1, 1, '2026-01-01')"},
		{"only marked as finished", "finished", "SELECT 1"},
		{"finished, less than half read", "finished", "INSERT INTO reading_days SELECT 1, date('2016-01-01', value || ' days'), 1, '1-49', 49 FROM n WHERE value % 100 = 0"},
		{"finishes the book", "finished", "INSERT INTO reading_days VALUES (1, '2026-01-01', 1, '1-100', 100)"},
	} {
		b.Run(c.name, func(b *testing.B) {
			d := dbtest.NewFile(b)
			ctx := auth.WithUser(context.Background(), auth.User{ID: 1, Role: auth.RoleReader})
			exec := func(query string) {
				if err := d.Write(ctx, func(tx *sql.Tx) error {
					_, err := tx.ExecContext(ctx, query)
					return err
				}); err != nil {
					b.Fatal(err)
				}
			}
			exec(`CREATE TEMP TABLE n AS WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 5000) SELECT value FROM n;
				INSERT INTO users (email, password_hash) VALUES ('a@example.com', '');
				INSERT INTO books (title, series, series_index, storage_key, file_size_bytes, file_sha256, page_count)
					SELECT 'Buku ' || value, 'Seri ' || (value / 5), value % 5, 'k', 1, value, 100 FROM n;
				INSERT INTO reading_days SELECT 1, date('2016-01-01', value || ' days'), 5000 + value % 200, '10-29', 20 FROM n WHERE value <= 3650;
				INSERT INTO reading_days SELECT 1, date('2016-01-01', value || ' days'), 6000 + value % 200, '10-29', 20 FROM n WHERE value <= 3650;
				INSERT INTO books_fts(books_fts) VALUES ('rebuild')`)
			if c.setup != "SELECT 1" {
				exec(c.setup)
			}
			log := slog.New(slog.NewTextHandler(io.Discard, nil))
			now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
			for b.Loop() {
				if c.name == "finishes the book" {
					b.StopTimer()
					exec("DELETE FROM book_reads; DELETE FROM badges")
					b.StartTimer()
				}
				now = now.Add(time.Second)
				u := update{position: &position{50, 50}, status: Status(c.status), clientUpdatedAt: now}
				if _, applied, err := save(ctx, d, log, 1, 1, u, now); err != nil || !applied {
					b.Fatal(applied, err)
				}
			}
		})
	}
}
