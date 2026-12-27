package catalog

import (
	"context"
	"database/sql"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// Migration 0101 rebuilds books_fts. On a library that was indexed without it,
// searches must give the same books and scores afterwards.
func TestPrefixIndexMigration(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "library.db")
	open := func() *db.DB {
		t.Helper()
		d, err := db.Open(ctx, path, slog.New(slog.DiscardHandler))
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	closeDB := func(d *db.DB) {
		t.Helper()
		if err := d.Close(); err != nil {
			t.Fatal(err)
		}
	}
	definition := func(d *db.DB) (s string) {
		t.Helper()
		if err := d.Read().QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE name = 'books_fts'").Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	type hit struct {
		id    int64
		score float64
	}
	results := func(d *db.DB) map[string][]hit {
		t.Helper()
		all := map[string][]hit{}
		for _, q := range []string{"a", "k", "ka", "kab", "ka se", "a b", "k-a", "é", "elan", "zzz"} {
			all[q] = nil
			err := each(ctx, d.Read(), func(rows *sql.Rows) error {
				var h hit
				err := rows.Scan(&h.id, &h.score)
				all[q] = append(all[q], h)
				return err
			}, "SELECT rowid, bm25(books_fts, 10, 1, 5, 5, 5) AS score FROM books_fts WHERE books_fts MATCH ? ORDER BY score, rowid", matchQuery(q))
			if err != nil {
				t.Fatal(err)
			}
		}
		return all
	}

	// Go back to the state before the migration, with the table of 0001.
	initial, err := os.ReadFile("../db/migrations/0001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	oldTable := regexp.MustCompile(`(?s)CREATE VIRTUAL TABLE books_fts .*?\);`).FindString(string(initial))
	d := open()
	exec(t, d, "DROP TABLE books_fts; "+oldTable+" DELETE FROM schema_migrations WHERE version = 101")
	if s := definition(d); strings.Contains(s, "prefix") {
		t.Fatalf("not the old table: %s", s)
	}
	seedLibrary(t, d, 300)
	list := addBooks(t, d, testBook{Title: "Élan ka", Description: "ka se"}, testBook{Title: "k-a"})
	before := results(d)
	if len(before["a"]) < 100 || len(before["elan"]) != 1 {
		t.Fatalf("too few matches to compare: %d and %d", len(before["a"]), len(before["elan"]))
	}
	dbtest.CheckFTS(t, d)
	closeDB(d)

	for _, start := range []string{"first", "second"} { // the second start changes nothing
		d = open()
		if s := definition(d); !strings.Contains(s, "prefix='1 2'") {
			t.Errorf("%s start: no prefix index: %s", start, s)
		}
		for q, got := range results(d) {
			if !slices.Equal(got, before[q]) {
				t.Errorf("%s start: q=%q gives %d books, before %d, or other scores", start, q, len(got), len(before[q]))
			}
		}
		dbtest.CheckFTS(t, d)
		if start == "first" {
			closeDB(d)
		}
	}
	defer closeDB(d)

	// The helpers of internal/db maintain the new index.
	h := newHandler(d)
	wantIDs(t, "before the edit", search(t, h, "q", "elan"), list[0])
	err = d.Write(ctx, func(tx *sql.Tx) error {
		if err := db.DeleteBook(ctx, tx, list[1]); err != nil {
			return err
		}
		return db.BooksFTS.Update(ctx, tx, list[0], func() error {
			_, err := tx.ExecContext(ctx, "UPDATE books SET title = 'Xyz' WHERE id = ?", list[0])
			return err
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	added := addBooks(t, d, testBook{Title: "xa"})
	wantIDs(t, "one letter", slices.Sorted(slices.Values(search(t, h, "q", "x"))), list[0], added[0])
	wantIDs(t, "two letters", search(t, h, "q", "xy"), list[0])
	wantIDs(t, "deleted title", search(t, h, "q", "k-a"))
	dbtest.CheckFTS(t, d)
}
