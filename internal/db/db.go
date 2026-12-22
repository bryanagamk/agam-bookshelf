// Package db is the SQLite layer: connections, migrations, transactions and
// full-text index maintenance.
//
// # Reading and writing
//
// SQLite allows one writer at a time, so there is one write connection and a
// pool of read-only connections:
//
//	err := d.Read().QueryRowContext(ctx, "SELECT title FROM books WHERE id = ?", id).Scan(&title)
//
//	err := d.Write(ctx, func(tx *sql.Tx) error { ... })  // commit, or roll back on error/panic
//	err := d.View(ctx, func(tx *sql.Tx) error { ... })   // several reads of one snapshot
//
// Inside Write use only tx. A nested Write waits for itself, and Read does not
// see the uncommitted changes. Keep network calls (R2, HTTP) out of Write: all
// other writers wait for it. Savepoint undoes a part of a Write.
//
// # Full-text search
//
// The *_fts tables are not maintained by triggers (PRD D4). Every INSERT,
// UPDATE of an indexed column, and DELETE on users, books, highlights and notes
// must use the helpers in fts.go, otherwise the index becomes corrupt.
//
// # Times
//
// Bind time.Time values. They are stored as UTC "YYYY-MM-DD HH:MM:SS", like
// CURRENT_TIMESTAMP, so they compare correctly in SQL; fractions of a second
// are dropped. DATETIME columns scan into time.Time, but expressions such as
// MAX(created_at) come back as strings.
//
// # Errors
//
// A missing row is sql.ErrNoRows. IsUniqueViolation recognises duplicates.
//
// # Migrations
//
// See migrate.go. Tests use package dbtest.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

const (
	readConns = 4

	// busyTimeout is how long a connection waits for a lock of another one.
	busyTimeout = 5 * time.Second

	// closeTimeout is how long Close waits for running queries. Together with
	// the HTTP shutdown timeout it must stay below the 10 seconds between
	// SIGTERM and SIGKILL.
	closeTimeout = time.Second
)

// readIdleTime is how long an unused read connection stays open. Each one holds
// a page cache of up to 2 MB plus its schema and full-text buffers, which is
// most of the memory of an idle server (PRD §5). Reopening adds about a
// millisecond to one request, so a minute keeps the connections during normal use
// and releases them soon after. The write connection stays open. A variable for
// tests.
var readIdleTime = time.Minute

// Queryer runs read queries. *sql.Tx implements it too, so a query function
// can be used both inside and outside a transaction.
type Queryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// DB is an open database. It is safe for concurrent use.
type DB struct {
	write, read  *sql.DB
	keep         *sql.DB // keeps an in-memory database alive, else nil
	closed       atomic.Bool
	closeTimeout time.Duration
}

// Open opens the database file, creating it and its directory if needed, and
// applies pending migrations.
func Open(ctx context.Context, path string, log *slog.Logger) (*DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}
	// Characters with a meaning in SQLite URI filenames.
	uri := "file:" + strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(path)
	if err := migrateURI(ctx, uri, url.Values{}, log); err != nil {
		return nil, err
	}
	d, err := open(ctx, uri, url.Values{})
	if err != nil {
		return nil, err
	}
	var mode string
	err = d.write.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode)
	if err == nil && mode != "wal" {
		err = fmt.Errorf("journal mode is %q, want wal", mode)
	}
	if err != nil {
		return nil, errors.Join(err, d.Close())
	}
	return d, nil
}

var memoryDBs atomic.Int64

// OpenMemory returns a new, migrated in-memory database for tests (see package
// dbtest). All its connections share the data; other databases do not see it.
// Unlike a file in WAL mode, readers wait while a Write is in progress.
func OpenMemory(ctx context.Context, log *slog.Logger) (*DB, error) {
	// The memdb VFS shares a database between connections by its name. The
	// better known cache=shared would fail with "table is locked" at once,
	// ignoring busy_timeout.
	uri := "file:/agam-memory-" + strconv.FormatInt(memoryDBs.Add(1), 10)
	params := url.Values{"vfs": {"memdb"}}

	keep, err := sql.Open("sqlite", dsn(uri, params))
	if err != nil {
		return nil, err
	}
	// The data disappears with the last connection.
	keep.SetMaxOpenConns(1)
	if err = keep.PingContext(ctx); err == nil {
		err = migrateURI(ctx, uri, params, log)
	}
	if err != nil {
		return nil, errors.Join(err, keep.Close())
	}
	d, err := open(ctx, uri, params)
	if err != nil {
		return nil, errors.Join(err, keep.Close())
	}
	d.keep = keep
	return d, nil
}

// dsn adds the settings of PRD §4 that belong to a connection, not to the file.
// The driver applies them to every new connection of a pool.
//
// Checkpointing is left alone on purpose. Litestream keeps a read transaction
// open, so SQLite's automatic checkpoints cannot discard WAL frames that are
// not replicated yet. Turning them off would let the WAL grow without limit
// whenever Litestream is not running, and an explicit checkpoint would compete
// with Litestream's own.
func dsn(uri string, extra url.Values, pragmas ...string) string {
	q := url.Values{
		"_pragma":      append([]string{fmt.Sprintf("busy_timeout(%d)", busyTimeout.Milliseconds()), "synchronous(NORMAL)"}, pragmas...),
		"_time_format": {"datetime"},
		"_timezone":    {"UTC"},
	}
	for k, v := range extra {
		q[k] = v
	}
	return uri + "?" + q.Encode()
}

func open(ctx context.Context, uri string, params url.Values) (*DB, error) {
	with := func(k, v string) url.Values {
		q := url.Values{k: {v}}
		for k, v := range params {
			q[k] = v
		}
		return q
	}
	// Taking the write lock at BEGIN lets busy_timeout do the waiting. A
	// transaction that upgrades from read to write fails at once instead.
	write, err := sql.Open("sqlite", dsn(uri, with("_txlock", "immediate"), "foreign_keys(1)", "journal_mode(WAL)"))
	if err != nil {
		return nil, err
	}
	write.SetMaxOpenConns(1)
	read, err := sql.Open("sqlite", dsn(uri, with("mode", "ro"), "foreign_keys(1)"))
	if err != nil {
		return nil, errors.Join(err, write.Close())
	}
	read.SetMaxOpenConns(readConns)
	read.SetMaxIdleConns(readConns)
	read.SetConnMaxIdleTime(readIdleTime)

	d := &DB{write: write, read: read, closeTimeout: closeTimeout}
	if err := errors.Join(d.checkWritable(ctx), d.Ping(ctx)); err != nil {
		return nil, errors.Join(fmt.Errorf("open database: %w", err), d.Close())
	}
	return d, nil
}

// checkWritable makes a real write. SQLite opens a file on a read-only volume
// without complaint, and even BEGIN IMMEDIATE succeeds there.
func (d *DB) checkWritable(ctx context.Context) error {
	return d.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, name, checksum) VALUES (-1, 'write check', '');
			DELETE FROM schema_migrations WHERE version = -1`)
		if err != nil {
			return fmt.Errorf("database is not writable: %w", err)
		}
		return nil
	})
}

// Read returns the read-only pool.
func (d *DB) Read() Queryer { return d.read }

// Write runs fn in a write transaction. It commits when fn returns nil and
// rolls back when fn fails or panics or ctx is cancelled. The error of fn is
// returned as it is, or wrapped. fn must not call Write.
//
// Return every unexpected error from fn. If fn ignores one after which SQLite
// has rolled back (a cancelled statement, a full disk), later statements fail
// and Write returns an error: it never saves a part. To skip a failed item on
// purpose use Savepoint.
func (d *DB) Write(ctx context.Context, fn func(tx *sql.Tx) error) error {
	if d.closed.Load() {
		return errClosed
	}
	return writeTx(ctx, d.write, fn)
}

// View runs fn in a read-only transaction: all its queries see the same
// snapshot of the database.
func (d *DB) View(ctx context.Context, fn func(tx *sql.Tx) error) error {
	return readTx(ctx, d.read, fn)
}

// Ping checks that the database file can be read. (A bare SELECT 1 would not
// touch the file.)
func (d *DB) Ping(ctx context.Context) error {
	var n int
	return d.read.QueryRowContext(ctx, "SELECT count(*) FROM (SELECT 1 FROM sqlite_schema LIMIT 1)").Scan(&n)
}

var errClosed = errors.New("database is closed")

// Close refuses new work, waits briefly for running queries and transactions,
// and closes all connections. When it is the last user of the file, SQLite then
// checkpoints and removes the WAL.
//
// If something is still running after the wait, Close returns an error and
// leaves that connection open: it is closed when its query ends. If the process
// exits first, SQLite discards the unfinished transaction at the next start.
func (d *DB) Close() error {
	if d.closed.Swap(true) {
		return nil
	}
	deadline := time.Now().Add(d.closeTimeout)
	// The writer goes last: only it can checkpoint.
	errs := []error{closePool(d.read, deadline), closePool(d.write, deadline)}
	if d.keep != nil {
		errs = append(errs, d.keep.Close())
	}
	return errors.Join(errs...)
}

// closePool closes the pool and waits for the connections in use, which
// sql.DB.Close does not do.
func closePool(pool *sql.DB, deadline time.Time) error {
	err := pool.Close()
	for pool.Stats().OpenConnections > 0 {
		if time.Now().After(deadline) {
			return errors.Join(err, errors.New("database closed with a query still running"))
		}
		time.Sleep(5 * time.Millisecond)
	}
	return err
}

// IsUniqueViolation reports whether err is a violated UNIQUE or PRIMARY KEY
// constraint, i.e. the row already exists.
func IsUniqueViolation(err error) bool {
	var e *sqlite.Error
	return errors.As(err, &e) &&
		(e.Code() == sqlite3.SQLITE_CONSTRAINT_UNIQUE || e.Code() == sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY)
}
