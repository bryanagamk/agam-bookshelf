package db_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

var (
	ctx     = context.Background()
	discard = slog.New(slog.DiscardHandler)
)

// eachKind runs a test on an in-memory and on a file database.
func eachKind(t *testing.T, test func(t *testing.T, d *db.DB)) {
	t.Run("memory", func(t *testing.T) { test(t, dbtest.New(t)) })
	t.Run("file", func(t *testing.T) { test(t, dbtest.NewFile(t)) })
}

func write(t testing.TB, d *db.DB, fn func(tx *sql.Tx) error) {
	t.Helper()
	if err := d.Write(ctx, fn); err != nil {
		t.Fatal(err)
	}
}

func exec(t testing.TB, d *db.DB, query string, args ...any) (id int64) {
	t.Helper()
	write(t, d, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, query, args...)
		if err == nil {
			id, err = res.LastInsertId()
		}
		return err
	})
	return id
}

func count(t testing.TB, d *db.DB, table string) (n int) {
	t.Helper()
	if err := d.Read().QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func addTag(ctx context.Context, tx *sql.Tx, name string) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO tags (name) VALUES (?)", name)
	return err
}

func TestWriteRollsBack(t *testing.T) {
	eachKind(t, func(t *testing.T, d *db.DB) {
		boom := errors.New("boom")
		if err := d.Write(ctx, func(tx *sql.Tx) error { return errors.Join(addTag(ctx, tx, "error"), boom) }); !errors.Is(err, boom) {
			t.Errorf("err = %v, want boom", err)
		}

		func() {
			defer func() {
				if v := recover(); v != "panic value" {
					t.Errorf("recovered %v, want the original panic", v)
				}
			}()
			_ = d.Write(ctx, func(tx *sql.Tx) error {
				if err := addTag(ctx, tx, "panic"); err != nil {
					t.Error(err)
				}
				panic("panic value")
			})
		}()

		// Cancelled between two statements, with fn not noticing.
		cancelled, cancel := context.WithCancel(ctx)
		err := d.Write(cancelled, func(tx *sql.Tx) error {
			defer cancel()
			return addTag(cancelled, tx, "cancel")
		})
		if !errors.Is(err, context.Canceled) {
			t.Errorf("cancelled: err = %v", err)
		}

		// Cancelled in the middle of a statement.
		short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
		defer cancel()
		start := time.Now()
		err = d.Write(short, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(short, "INSERT INTO tags (name) "+endless)
			return err
		})
		if err == nil || time.Since(start) > 5*time.Second {
			t.Errorf("endless statement: err = %v after %v", err, time.Since(start))
		}

		if n := count(t, d, "tags"); n != 0 {
			t.Errorf("%d rows survived a rollback", n)
		}
		// The writer still works.
		write(t, d, func(tx *sql.Tx) error { return addTag(ctx, tx, "ok") })
		if n := count(t, d, "tags"); n != 1 {
			t.Errorf("tags = %d, want 1", n)
		}
	})
}

// SQLite rolls back everything when a writing statement is interrupted. If fn
// ignores that, its later statements must not be saved on their own.
func TestWriteNeverSavesAPart(t *testing.T) {
	interrupt := func(t *testing.T, tx *sql.Tx) {
		short, cancel := context.WithTimeout(ctx, 30*time.Millisecond)
		defer cancel()
		if _, err := tx.ExecContext(short, "INSERT INTO tags (name) "+endless); err == nil {
			t.Error("endless statement ended")
		}
	}
	for name, fn := range map[string]func(t *testing.T, tx *sql.Tx) error{
		"later error ignored": func(t *testing.T, tx *sql.Tx) error {
			interrupt(t, tx)
			if err := addTag(ctx, tx, "after"); err == nil {
				t.Error("a statement after the rollback succeeded")
			}
			return nil
		},
		"later error returned": func(t *testing.T, tx *sql.Tx) error { interrupt(t, tx); return addTag(ctx, tx, "after") },
		"nothing later":        func(t *testing.T, tx *sql.Tx) error { interrupt(t, tx); return nil },
		"inside a savepoint": func(t *testing.T, tx *sql.Tx) error {
			_ = db.Savepoint(ctx, tx, func() error { interrupt(t, tx); return errors.New("skip") })
			_ = db.Savepoint(ctx, tx, func() error { return addTag(ctx, tx, "after") })
			return nil
		},
		"explicit commit": func(_ *testing.T, tx *sql.Tx) error {
			_, _ = tx.ExecContext(ctx, "COMMIT")
			_ = addTag(ctx, tx, "after")
			return nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			eachKind(t, func(t *testing.T, d *db.DB) {
				err := d.Write(ctx, func(tx *sql.Tx) error {
					if err := addTag(ctx, tx, "before"); err != nil {
						return err
					}
					return fn(t, tx)
				})
				if err == nil || !strings.Contains(err.Error(), "nothing was saved") {
					t.Errorf("err = %v", err)
				}
				if n := count(t, d, "tags"); n != 0 {
					t.Errorf("%d rows were saved", n)
				}
				write(t, d, func(tx *sql.Tx) error { return addTag(ctx, tx, "next") })
				if n := count(t, d, "tags"); n != 1 {
					t.Errorf("tags = %d after the next Write, want 1", n)
				}
			})
		})
	}
}

func TestSavepoint(t *testing.T) {
	eachKind(t, func(t *testing.T, d *db.DB) {
		write(t, d, func(tx *sql.Tx) error {
			for i, name := range []string{"a", "b", "a", "c"} {
				err := db.Savepoint(ctx, tx, func() error {
					if err := addTag(ctx, tx, fmt.Sprint("item ", i)); err != nil {
						return err
					}
					return addTag(ctx, tx, name)
				})
				if db.IsUniqueViolation(err) != (i == 2) || (err != nil) != (i == 2) {
					t.Errorf("item %d: %v", i, err)
				}
			}
			// A cancelled context must not keep the savepoint open.
			c, cancel := context.WithCancel(ctx)
			if err := db.Savepoint(c, tx, func() error { cancel(); return addTag(c, tx, "x") }); !errors.Is(err, context.Canceled) {
				t.Errorf("cancelled: %v", err)
			}
			return nil
		})
		if n := count(t, d, "tags"); n != 6 {
			t.Errorf("tags = %d, want the 6 of the three good items", n)
		}
	})
}

// endless is a SELECT that never finishes.
const endless = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT 'n' || x FROM c WHERE x < 0"

func TestPragmasOnEveryConnection(t *testing.T) {
	d := dbtest.NewFile(t)
	check := func(q db.Queryer) {
		t.Helper()
		for pragma, want := range map[string]string{"foreign_keys": "1", "busy_timeout": "5000", "synchronous": "1", "journal_mode": "wal"} {
			var got string
			if err := q.QueryRowContext(ctx, "PRAGMA "+pragma).Scan(&got); err != nil || got != want {
				t.Errorf("%s = %q, %v, want %s", pragma, got, err, want)
			}
		}
	}
	// Nested, so that every View needs another connection of the pool.
	var nest func(n int) error
	nest = func(n int) error {
		if n == 0 {
			return nil
		}
		return d.View(ctx, func(tx *sql.Tx) error { check(tx); return nest(n - 1) })
	}
	if err := nest(4); err != nil {
		t.Fatal(err)
	}
	write(t, d, func(tx *sql.Tx) error { check(tx); return nil })
}

func TestForeignKeysAndChecksAreEnforced(t *testing.T) {
	eachKind(t, func(t *testing.T, d *db.DB) {
		for _, q := range []string{
			"INSERT INTO shelves (user_id, name) VALUES (99, 'x')",
			"INSERT INTO users (email, password_hash, role) VALUES ('a', 'x', 'owner')",
			"INSERT INTO books (title, storage_key, file_size_bytes, file_sha256) VALUES ('a', 'k', 1, 's')",
		} {
			if err := d.Write(ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, q); return err }); err == nil {
				t.Errorf("accepted: %s", q)
			}
		}
	})
}

func TestReadersCannotWrite(t *testing.T) {
	eachKind(t, func(t *testing.T, d *db.DB) {
		err := d.View(ctx, func(tx *sql.Tx) error { return addTag(ctx, tx, "x") })
		if err == nil || !strings.Contains(err.Error(), "readonly") {
			t.Errorf("err = %v, want readonly", err)
		}
	})
}

func TestViewIsASnapshot(t *testing.T) {
	d := dbtest.NewFile(t)
	err := d.View(ctx, func(tx *sql.Tx) error {
		var before, after int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tags").Scan(&before); err != nil {
			return err
		}
		exec(t, d, "INSERT INTO tags (name) VALUES ('new')") // a reader does not block the writer
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tags").Scan(&after); err != nil {
			return err
		}
		if before != 0 || after != 0 {
			t.Errorf("before %d, after %d, want 0 and 0", before, after)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// No "database is locked", with readers and a second process-like handle on the
// same file (as Litestream has) competing for the write lock.
func TestParallelWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "parallel.db")
	var dbs []*db.DB
	for range 2 {
		d, err := db.Open(ctx, path, discard)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = d.Close() }()
		dbs = append(dbs, d)
	}
	exec(t, dbs[0], "INSERT INTO tags (id, name) VALUES (1, '0')")

	const goroutines, each = 16, 40
	var wg sync.WaitGroup
	for g := range goroutines {
		d := dbs[g%2]
		wg.Go(func() {
			for i := range each {
				err := d.Write(ctx, func(tx *sql.Tx) error {
					// Read, then write: a deferred transaction would fail here.
					var n int
					if err := tx.QueryRowContext(ctx, "SELECT CAST(name AS INTEGER) FROM tags WHERE id = 1").Scan(&n); err != nil {
						return err
					}
					if _, err := tx.ExecContext(ctx, "UPDATE tags SET name = ? WHERE id = 1", n+1); err != nil {
						return err
					}
					return addTag(ctx, tx, fmt.Sprintf("tag-%d-%d", g, i))
				})
				if err != nil {
					t.Errorf("write: %v", err)
				}
			}
		})
		wg.Go(func() {
			for range each {
				var n int
				if err := d.Read().QueryRowContext(ctx, "SELECT count(*) FROM tags").Scan(&n); err != nil {
					t.Errorf("read: %v", err)
				}
			}
		})
	}
	wg.Wait()
	var counter int
	if err := dbs[1].Read().QueryRowContext(ctx, "SELECT CAST(name AS INTEGER) FROM tags WHERE id = 1").Scan(&counter); err != nil {
		t.Fatal(err)
	}
	if counter != goroutines*each || count(t, dbs[0], "tags") != goroutines*each+1 {
		t.Errorf("counter = %d, rows = %d: updates were lost", counter, count(t, dbs[0], "tags"))
	}
}

func TestMemoryDatabasesAreIsolated(t *testing.T) {
	for i := range 4 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			t.Parallel()
			d := dbtest.New(t)
			var wg sync.WaitGroup
			for g := range 4 {
				wg.Go(func() {
					for n := range 10 {
						if err := d.Write(ctx, func(tx *sql.Tx) error { return addTag(ctx, tx, fmt.Sprint(g, "-", n)) }); err != nil {
							t.Error(err)
						}
						var c int // from another connection than the writer
						if err := d.Read().QueryRowContext(ctx, "SELECT count(*) FROM tags").Scan(&c); err != nil || c == 0 {
							t.Errorf("reader sees %d rows, %v", c, err)
						}
					}
				})
			}
			wg.Wait()
			if n := count(t, d, "tags"); n != 40 {
				t.Errorf("tags = %d, want only the 40 of this test", n)
			}
		})
	}
}

func TestTimes(t *testing.T) {
	d := dbtest.New(t)
	exec(t, d, "INSERT INTO users (id, email, password_hash) VALUES (1, 'a', 'x')")
	at := time.Date(2026, 12, 22, 17, 0, 0, 123456789, time.FixedZone("WIB", 7*3600))
	exec(t, d, "INSERT INTO sessions (id, user_id, expires_at) VALUES ('s', 1, ?)", at)

	var raw string
	var got, created time.Time
	err := d.Read().QueryRowContext(ctx, "SELECT CAST(expires_at AS TEXT), expires_at, created_at FROM sessions").Scan(&raw, &got, &created)
	if err != nil {
		t.Fatal(err)
	}
	if raw != "2026-12-22 10:00:00" || !got.Equal(at.Truncate(time.Second)) || got.Location() != time.UTC {
		t.Errorf("stored %q, read %v", raw, got)
	}
	if age := time.Since(created); age < -time.Second || age > time.Minute {
		t.Errorf("CURRENT_TIMESTAMP reads as %v", created)
	}
}

func TestIsUniqueViolation(t *testing.T) {
	d := dbtest.New(t)
	insert := func(id int, name string) error {
		return d.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "INSERT INTO tags (id, name) VALUES (?, ?)", id, name)
			return err
		})
	}
	if err := insert(1, "a"); err != nil || db.IsUniqueViolation(err) {
		t.Fatal(err)
	}
	if err := insert(2, "a"); !db.IsUniqueViolation(err) {
		t.Errorf("duplicate name: %v", err)
	}
	if err := insert(1, "b"); !db.IsUniqueViolation(err) {
		t.Errorf("duplicate id: %v", err)
	}
	if db.IsUniqueViolation(sql.ErrNoRows) {
		t.Error("ErrNoRows is not a unique violation")
	}
}

func TestOpenPaths(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "new dir", "50% a?b#c.db")
	d, err := db.Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Error(err)
	}
	if err := errors.Join(d.Ping(ctx), d.Close(), d.Close()); err != nil {
		t.Error(err)
	}

	bad := filepath.Join(dir, "bad.db")
	if err := os.WriteFile(bad, []byte(strings.Repeat("not a database ", 100)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Open(ctx, bad, discard); err == nil {
		t.Error("opened a file that is not a database")
	}
	if _, err := db.Open(ctx, filepath.Join(bad, "x.db"), discard); err == nil {
		t.Error("opened a path below a file")
	}
}

func TestPing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	d, err := db.Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Ping(ctx); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()
	if err := d.Ping(ctx); err == nil {
		t.Error("Ping works on a closed database")
	}
}

func TestCloseWaitsForRunningTransaction(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	d, err := db.Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	started, finish, written := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		written <- d.Write(ctx, func(tx *sql.Tx) error {
			close(started)
			<-finish
			return addTag(ctx, tx, "late")
		})
	}()
	<-started
	closed := make(chan error, 1)
	go func() { closed <- d.Close() }()
	select {
	case err := <-closed:
		t.Fatalf("Close returned during a transaction: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if err := d.Write(ctx, func(*sql.Tx) error { return nil }); err == nil {
		t.Error("new Write accepted while closing")
	}
	close(finish)
	if err := errors.Join(<-written, <-closed); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path + "-wal"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("WAL file after a clean close: %v", err)
	}
	d, err = db.Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	if n := count(t, d, "tags"); n != 1 {
		t.Errorf("tags = %d, want the committed row", n)
	}
}

// A query that does not end must not block Close forever, nor crash when its
// database is closed under it.
func TestCloseGivesUpOnEndlessQuery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	d, err := db.Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	query, cancel := context.WithCancel(ctx)
	defer cancel()
	written := make(chan error, 1)
	started := make(chan struct{})
	go func() {
		written <- d.Write(query, func(tx *sql.Tx) error {
			if err := addTag(query, tx, "lost"); err != nil {
				return err
			}
			close(started)
			_, err := tx.ExecContext(query, "INSERT INTO tags (name) "+endless)
			return err
		})
	}()
	<-started
	start := time.Now()
	if err := d.Close(); err == nil || time.Since(start) > 3*time.Second {
		t.Errorf("Close = %v after %v, want an error after about 1s", err, time.Since(start))
	}
	cancel()
	if err := <-written; err == nil {
		t.Error("cancelled write succeeded")
	}
	d, err = db.Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	if n := count(t, d, "tags"); n != 0 {
		t.Errorf("unfinished transaction left %d rows", n)
	}
}
