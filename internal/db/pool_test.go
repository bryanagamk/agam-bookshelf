package db

import (
	"context"
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Read connections are closed when idle, and new ones work like the first.
func TestIdleReadersAreClosed(t *testing.T) {
	old := readIdleTime
	readIdleTime = 50 * time.Millisecond
	t.Cleanup(func() { readIdleTime = old })
	ctx := context.Background()

	open := map[string]func() (*DB, error){
		"file":   func() (*DB, error) { return Open(ctx, filepath.Join(t.TempDir(), "x.db"), discard) },
		"memory": func() (*DB, error) { return OpenMemory(ctx, discard) },
	}
	for name, open := range open {
		t.Run(name, func(t *testing.T) {
			d, err := open()
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = d.Close() }()
			if err := d.Write(ctx, func(tx *sql.Tx) error { _, err := tx.Exec("INSERT INTO tags (name) VALUES ('kept')"); return err }); err != nil {
				t.Fatal(err)
			}
			// useAll opens every read connection and checks its settings.
			useAll := func() {
				t.Helper()
				var nest func(n int) error
				nest = func(n int) error {
					if n == 0 {
						if got := d.read.Stats().OpenConnections; got != readConns {
							t.Errorf("open connections = %d, want %d", got, readConns)
						}
						return nil
					}
					return d.View(ctx, func(tx *sql.Tx) error {
						var tag, foreignKeys, busy string
						err := tx.QueryRow("SELECT (SELECT name FROM tags), (SELECT foreign_keys FROM pragma_foreign_keys), (SELECT timeout FROM pragma_busy_timeout)").
							Scan(&tag, &foreignKeys, &busy)
						if err != nil || tag != "kept" || foreignKeys != "1" || busy != "5000" {
							t.Errorf("tag %q, foreign_keys %s, busy_timeout %s, %v", tag, foreignKeys, busy, err)
						}
						if _, err := tx.Exec("DELETE FROM tags"); err == nil {
							t.Error("read connection can write")
						}
						return nest(n - 1)
					})
				}
				if err := nest(readConns); err != nil {
					t.Fatal(err)
				}
			}
			useAll()
			// database/sql looks for idle connections at most once a second.
			for deadline := time.Now().Add(10 * time.Second); d.read.Stats().OpenConnections > 0; time.Sleep(20 * time.Millisecond) {
				if time.Now().After(deadline) {
					t.Fatalf("%d idle connections are still open", d.read.Stats().OpenConnections)
				}
			}
			if got := d.write.Stats().OpenConnections; got != 1 {
				t.Errorf("write connections = %d, want 1", got)
			}
			useAll()
		})
	}
}

func TestReadOnlyDatabaseIsRefused(t *testing.T) {
	ctx, path := context.Background(), filepath.Join(t.TempDir(), "x.db")
	d, err := Open(ctx, path, discard)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	want := func(err error) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), "not writable") {
			t.Errorf("err = %v, want not writable", err)
		}
	}
	// mode=ro stands in for a read-only volume.
	_, err = open(ctx, "file:"+path, url.Values{"mode": {"ro"}})
	want(err)

	if os.Getuid() == 0 {
		return // root may write to any file
	}
	if err := os.Chmod(path, 0o400); err != nil {
		t.Fatal(err)
	}
	_, err = Open(ctx, path, discard)
	want(err)
}

func TestWriteCheckLeavesNothing(t *testing.T) {
	d, err := OpenMemory(context.Background(), discard)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	var n int
	if err := d.read.QueryRow("SELECT count(*) FROM schema_migrations WHERE version < 1").Scan(&n); err != nil || n != 0 {
		t.Errorf("%d rows left, %v", n, err)
	}
}
