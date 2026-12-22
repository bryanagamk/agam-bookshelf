// Package dbtest provides databases for tests.
package dbtest

import (
	"context"
	"database/sql"
	"log/slog"
	"path/filepath"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// New returns an empty, migrated in-memory database that only this test sees.
// It is closed when the test ends.
func New(t testing.TB) *db.DB {
	t.Helper()
	d, err := db.OpenMemory(context.Background(), slog.New(slog.DiscardHandler))
	return register(t, d, err)
}

// NewFile is New with a file in WAL mode, as in production. Use it for tests
// about concurrency or performance: in-memory readers wait for the writer.
func NewFile(t testing.TB) *db.DB {
	t.Helper()
	d, err := db.Open(context.Background(), filepath.Join(t.TempDir(), "test.db"), slog.New(slog.DiscardHandler))
	return register(t, d, err)
}

func register(t testing.TB, d *db.DB, err error) *db.DB {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := d.Close(); err != nil {
			t.Errorf("close database: %v", err)
		}
	})
	return d
}

// CheckFTS fails the test if a full-text index does not match its table. Call
// it at the end of every test that writes books, highlights or notes.
func CheckFTS(t testing.TB, d *db.DB) {
	t.Helper()
	ctx := context.Background()
	for _, table := range []string{"books_fts", "highlights_fts", "notes_fts"} {
		err := d.Write(ctx, func(tx *sql.Tx) error {
			// rank 1 also compares the index with the external content table.
			_, err := tx.ExecContext(ctx, "INSERT INTO "+table+"("+table+", rank) VALUES('integrity-check', 1)") //nolint:gosec // G202: table is one of the names above
			return err
		})
		if err != nil {
			t.Errorf("%s does not match its table: %v", table, err)
		}
	}
}
