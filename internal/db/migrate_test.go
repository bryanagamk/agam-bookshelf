package db

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log/slog"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

var discard = slog.New(slog.DiscardHandler)

func files(pairs ...string) fstest.MapFS {
	dir := fstest.MapFS{}
	for i := 0; i < len(pairs); i += 2 {
		dir[pairs[i]] = &fstest.MapFile{Data: []byte(pairs[i+1])}
	}
	return dir
}

// migrationPool is a connection like the one migrateURI uses.
func migrationPool(t *testing.T) *sql.DB {
	t.Helper()
	pool, err := sql.Open("sqlite", dsn("file:"+filepath.Join(t.TempDir(), "m.db"), url.Values{"_txlock": {"immediate"}}, "foreign_keys(0)"))
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = pool.Close() })
	return pool
}

func names(t *testing.T, pool *sql.DB, query string) string {
	t.Helper()
	var s string
	if err := pool.QueryRow("SELECT coalesce(group_concat(name, ' '), '') FROM (" + query + ")").Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}

const (
	appliedSQL = "SELECT name FROM schema_migrations ORDER BY rowid"
	tablesSQL  = "SELECT name FROM sqlite_schema WHERE type = 'table' AND name <> 'schema_migrations' ORDER BY name"
)

func TestMigrateOutOfOrder(t *testing.T) {
	pool, ctx := migrationPool(t), context.Background()
	dir := files("0001_a.sql", "CREATE TABLE a(x)", "0100_c.sql", "CREATE TABLE c(x)")
	for range 2 { // idempotent
		if err := migrate(ctx, pool, dir, discard); err != nil {
			t.Fatal(err)
		}
	}
	// Merged later by another track.
	dir["0002_b.sql"] = &fstest.MapFile{Data: []byte("CREATE TABLE b(x); INSERT INTO b VALUES (1);")}
	if err := migrate(ctx, pool, dir, discard); err != nil {
		t.Fatal(err)
	}
	if got := names(t, pool, appliedSQL); got != "0001_a.sql 0002_b.sql 0100_c.sql" {
		t.Errorf("applied: %s", got)
	}
	if got := names(t, pool, tablesSQL); got != "a b c" {
		t.Errorf("tables: %s", got)
	}

	// An older build still starts, and says what it does not know.
	var log bytes.Buffer
	delete(dir, "0100_c.sql")
	if err := migrate(ctx, pool, dir, slog.New(slog.NewTextHandler(&log, nil))); err != nil || !strings.Contains(log.String(), "0100_c.sql") {
		t.Errorf("rolled back build: %v, log %q", err, log.String())
	}
}

func TestMigrateFailureLeavesNoTrace(t *testing.T) {
	pool, ctx := migrationPool(t), context.Background()
	dir := files(
		"0001_ok.sql", "CREATE TABLE ok(x);",
		"0002_bad.sql", "CREATE TABLE half(x); INSERT INTO ok VALUES (1); INSERT INTO missing VALUES (1); CREATE TABLE rest(x);",
		"0003_later.sql", "CREATE TABLE later(x);",
	)
	err := migrate(ctx, pool, dir, discard)
	if err == nil || !strings.Contains(err.Error(), "0002_bad.sql") {
		t.Fatalf("err = %v, want one that names 0002_bad.sql", err)
	}
	if a, tb := names(t, pool, appliedSQL), names(t, pool, tablesSQL); a != "0001_ok.sql" || tb != "ok" {
		t.Errorf("after failure: applied %q, tables %q", a, tb)
	}
	if got := names(t, pool, "SELECT x AS name FROM ok"); got != "" {
		t.Errorf("row of the failed migration survived: %s", got)
	}

	dir["0002_bad.sql"].Data = []byte("CREATE TABLE half(x);") // never applied, so it may change
	if err := migrate(ctx, pool, dir, discard); err != nil {
		t.Fatal(err)
	}
	if got := names(t, pool, tablesSQL); got != "half later ok" {
		t.Errorf("tables after the fix: %s", got)
	}
}

func TestMigrateRejects(t *testing.T) {
	ctx := context.Background()
	for name, tt := range map[string]struct {
		dir  fstest.MapFS
		want string
	}{
		"changed after it was applied": {files("0001_a.sql", "CREATE TABLE a(x, y)"), "add a new migration"},
		"number reused":                {files("0001_other.sql", "CREATE TABLE o(x)"), "add a new migration"},
		"duplicate number":             {files("0002_a.sql", "", "0002_b.sql", ""), "same number"},
		"bad name":                     {files("2_a.sql", ""), "must look like"},
		"commit":                       {files("0002_a.sql", "CREATE TABLE b(x);\n commit;"), "ended early"},
		"commit first":                 {files("0002_a.sql", "COMMIT; CREATE TABLE b(x);"), "ended early"},
		"commit within a line":         {files("0002_a.sql", "CREATE TABLE b(x); COMMIT; CREATE TABLE c(x);"), "ended early"},
		"end":                          {files("0002_a.sql", "CREATE TABLE b(x);\nEND;\nCREATE TABLE c(x);"), "ended early"},
		"rollback":                     {files("0002_a.sql", "CREATE TABLE b(x); ROLLBACK; CREATE TABLE c(x);"), "ended early"},
		"rollback last":                {files("0002_a.sql", "CREATE TABLE b(x); /* */ ROLLBACK"), "ended early"},
		"dangling reference": {files("0002_a.sql",
			"CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(p REFERENCES p); INSERT INTO c VALUES (7);"), "rows in c that refer to missing rows in p"},
	} {
		t.Run(name, func(t *testing.T) {
			pool := migrationPool(t)
			if err := migrate(ctx, pool, files("0001_a.sql", "CREATE TABLE a(x)"), discard); err != nil {
				t.Fatal(err)
			}
			if err := migrate(ctx, pool, tt.dir, discard); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("err = %v, want %q", err, tt.want)
			}
			if got := names(t, pool, tablesSQL); got != "a" {
				t.Errorf("tables = %s, want a", got)
			}
		})
	}
}

// Words that look like the end of a transaction but are not.
func TestMigrateAcceptsTriggersAndComments(t *testing.T) {
	pool, ctx := migrationPool(t), context.Background()
	dir := files("0001_a.sql", `/*
commit later
*/
CREATE TABLE a(x); -- ROLLBACK
CREATE TRIGGER tr AFTER INSERT ON a WHEN new.x = 1 BEGIN
  INSERT INTO a VALUES (2);
END;
INSERT INTO a VALUES (1);`)
	if err := migrate(ctx, pool, dir, discard); err != nil {
		t.Fatal(err)
	}
	if got := names(t, pool, "SELECT x AS name FROM a"); got != "1 2" {
		t.Errorf("rows: %s", got)
	}
}

// Rebuilding a parent table must not cascade into its children.
func TestMigrateCanRebuildParentTable(t *testing.T) {
	pool, ctx := migrationPool(t), context.Background()
	dir := files("0001_a.sql", `CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(name, p REFERENCES p(id) ON DELETE CASCADE);
		INSERT INTO p VALUES (1); INSERT INTO c VALUES ('child', 1);`)
	if err := migrate(ctx, pool, dir, discard); err != nil {
		t.Fatal(err)
	}
	dir["0002_b.sql"] = &fstest.MapFile{Data: []byte(`CREATE TABLE p2(id INTEGER PRIMARY KEY, extra TEXT);
		INSERT INTO p2(id) SELECT id FROM p; DROP TABLE p; ALTER TABLE p2 RENAME TO p;`)}
	if err := migrate(ctx, pool, dir, discard); err != nil {
		t.Fatal(err)
	}
	if got := names(t, pool, "SELECT c.name FROM c JOIN p ON p.id = c.p"); got != "child" {
		t.Errorf("children after the rebuild: %q", got)
	}
}

// The real migrations must work on a database that has data since 0001.
func TestMigrateExistingData(t *testing.T) {
	pool, ctx := migrationPool(t), context.Background()
	all, err := fs.Sub(embedded, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	first, err := fs.ReadFile(all, "0001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	if err := migrate(ctx, pool, files("0001_init.sql", string(first)), discard); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(`INSERT INTO users (id, email, display_name, password_hash, role) VALUES (1, 'a', 'A', 'ha', 'admin'), (2, 'b', 'B', 'hb', 'reader');
		INSERT INTO sessions (id, user_id, expires_at) VALUES ('s', 2, '2030-01-01');
		INSERT INTO shelves (user_id, name) VALUES (2, 'Favorit');
		INSERT INTO books (title, storage_key, file_size_bytes, file_sha256, page_count) VALUES ('Lama', 'k', 1, 'x', 1);`); err != nil {
		t.Fatal(err)
	}
	for range 2 { // idempotent
		if err := migrate(ctx, pool, all, discard); err != nil {
			t.Fatal(err)
		}
	}
	const users = "SELECT id || email || display_name || password_hash || role || password_change_suggested AS name FROM users ORDER BY id"
	if got := names(t, pool, users); got != "1aAhaadmin0 2bBhbreader0" {
		t.Errorf("users: %s", got)
	}
	if got := names(t, pool, "SELECT id || name AS name FROM (SELECT s.id, h.name FROM sessions s JOIN shelves h USING (user_id))"); got != "sFavorit" {
		t.Errorf("rows of the user: %q", got)
	}
	if got := names(t, pool, "SELECT title AS name FROM books WHERE uploaded_by IS NULL"); got != "Lama" {
		t.Errorf("books without an uploader: %q", got)
	}
	if _, err := pool.Exec("UPDATE users SET role = 'owner' WHERE id = 2"); err == nil {
		t.Error("an unknown role was stored")
	}
	// New users too, unless the writer says otherwise.
	if _, err := pool.Exec("INSERT INTO users (id, email, password_hash) VALUES (3, 'c', 'hc')"); err != nil {
		t.Fatal(err)
	}
	if got := names(t, pool, "SELECT password_change_suggested AS name FROM users WHERE id = 3"); got != "0" {
		t.Errorf("default = %s, want 0", got)
	}
}

func TestOpenConcurrentlyAppliesOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	dir, err := fs.Sub(embedded, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	list, err := loadMigrations(dir)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			d, err := Open(context.Background(), path, discard)
			if err != nil {
				t.Error(err)
				return
			}
			defer func() { _ = d.Close() }()
			var n int
			if err := d.Read().QueryRowContext(context.Background(), "SELECT count(*) FROM schema_migrations").Scan(&n); err != nil || n != len(list) {
				t.Errorf("applied = %d, %v, want %d", n, err, len(list))
			}
		})
	}
	wg.Wait()
}

// Another process may be writing to a file that is not in WAL mode yet. SQLite
// itself does not wait then.
func TestOpenWaitsForWriterBeforeWAL(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "x.db")
	// COMMIT needs an exclusive lock and may meet the short read lock of a
	// connection attempt, so this writer needs a busy_timeout too.
	other, err := sql.Open("sqlite", dsn("file:"+path, url.Values{}))
	if err != nil {
		t.Fatal(err)
	}
	other.SetMaxOpenConns(1)
	defer func() { _ = other.Close() }()
	if _, err := other.Exec("BEGIN IMMEDIATE"); err != nil {
		t.Fatal(err)
	}

	pool, err := sql.Open("sqlite", dsn("file:"+path, url.Values{}, "journal_mode(WAL)"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = pool.Close() }()
	if err := connect(ctx, pool, 50*time.Millisecond); err == nil || !strings.Contains(err.Error(), "SQLITE_BUSY") {
		t.Errorf("after the wait: err = %v, want SQLITE_BUSY", err)
	}
	short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := Open(short, path, discard); !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > busyTimeout/2 {
		t.Errorf("cancelled: err = %v after %v, want the context error soon", err, time.Since(start))
	}

	opened := make(chan error, 1)
	go func() {
		d, err := Open(ctx, path, discard)
		if err == nil {
			err = d.Close()
		}
		opened <- err
	}()
	select {
	case err := <-opened:
		t.Fatalf("Open returned while the file was locked: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if _, err := other.Exec("COMMIT"); err != nil {
		t.Fatal(err)
	}
	if err := <-opened; err != nil {
		t.Error(err)
	}
}

// 0007 may reach a database that has already run 0106 and 0107 of another track.
func TestMigrateAnnotationKeysLate(t *testing.T) {
	pool, ctx := migrationPool(t), context.Background()
	all, err := fs.Sub(embedded, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	const late = "0007_annotation_keys.sql"
	before := fstest.MapFS{}
	list, err := loadMigrations(all)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range list {
		if m.name != late {
			before[m.name] = &fstest.MapFile{Data: []byte(m.sql)}
		}
	}
	// The real one comes with AB-055; until then something in its place.
	if before["0106_private_books.sql"] == nil {
		before["0106_private_books.sql"] = &fstest.MapFile{Data: []byte("ALTER TABLE books ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;")}
	}
	if err := migrate(ctx, pool, before, discard); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(`INSERT INTO users (id, email, password_hash) VALUES (1, 'a', 'h');
		INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count) VALUES (1, 'Lama', 'k', 1, 'x', 9);
		INSERT INTO bookmarks (user_id, book_id, page, label) VALUES (1, 1, 5, 'lama');`); err != nil {
		t.Fatal(err)
	}
	const others = "SELECT name || sql AS name FROM sqlite_schema WHERE sql IS NOT NULL AND name <> 'annotation_keys' ORDER BY name"
	schema := names(t, pool, others)
	for range 2 {
		if err := migrate(ctx, pool, all, discard); err != nil {
			t.Fatal(err)
		}
	}
	if got := names(t, pool, others); got != schema {
		t.Errorf("the other tables changed:\n%s\nbefore:\n%s", got, schema)
	}
	if got := names(t, pool, "SELECT label AS name FROM bookmarks"); got != "lama" {
		t.Errorf("bookmarks: %q", got)
	}
	if _, err := pool.Exec("INSERT INTO annotation_keys (user_id, key, kind, item_id) VALUES (1, 'k', 'bookmark', 1)"); err != nil {
		t.Error(err)
	}
}
