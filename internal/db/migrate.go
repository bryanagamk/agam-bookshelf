package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/url"
	"regexp"
	"strconv"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// Migrations are the files migrations/NNNN_name.sql. Numbers are reserved per
// track: BE-1 0001-0099, BE-2 0100-0199, OPS 0200-0299.
//
// Every file that the database has not recorded yet is applied, in numeric
// order. Tracks merge independently, so 0002 may arrive after 0100 was applied:
// it then runs after 0100, while a fresh database runs it before. A migration
// must therefore not depend on another track's higher-numbered migration.
//
// Each file runs in one transaction together with its record, so a failed
// migration leaves no trace and is retried at the next start. Rules for a file:
//
//   - Never change it once merged; add a new one. Changes are detected.
//   - No COMMIT, END or ROLLBACK statement (the migration fails), and no PRAGMA
//     (most have no effect in a transaction).
//   - Foreign keys are not enforced while it runs, so that a table can be
//     rebuilt (create, copy, drop, rename) without cascading. They are checked
//     before the commit.
//   - After changing indexed text of existing rows, or rebuilding books,
//     highlights or notes, run INSERT INTO x_fts(x_fts) VALUES('rebuild').
//
//go:embed migrations/*.sql
var embedded embed.FS

type migration struct {
	version             int
	name, sql, checksum string
}

var migrationName = regexp.MustCompile(`^([0-9]{4})_[a-z0-9_]+\.sql$`)

// loadMigrations returns the migrations in dir, sorted by version.
func loadMigrations(dir fs.FS) ([]migration, error) {
	entries, err := fs.ReadDir(dir, ".") // sorted by name
	if err != nil {
		return nil, err
	}
	var list []migration
	for _, e := range entries {
		m := migrationName.FindStringSubmatch(e.Name())
		if m == nil {
			return nil, fmt.Errorf("migration %s: name must look like 0001_name.sql", e.Name())
		}
		version, err := strconv.Atoi(m[1])
		if err != nil {
			return nil, err
		}
		if n := len(list); n > 0 && list[n-1].version == version {
			return nil, fmt.Errorf("migrations %s and %s have the same number", list[n-1].name, e.Name())
		}
		data, err := fs.ReadFile(dir, e.Name())
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(data)
		list = append(list, migration{version, e.Name(), string(data), hex.EncodeToString(sum[:])})
	}
	return list, nil
}

// migrateURI applies the embedded migrations over a connection of its own,
// because foreign_keys cannot be switched inside a transaction.
func migrateURI(ctx context.Context, uri string, params url.Values, log *slog.Logger) (err error) {
	dir, err := fs.Sub(embedded, "migrations")
	if err != nil {
		return err
	}
	q := url.Values{"_txlock": {"immediate"}}
	for k, v := range params {
		q[k] = v
	}
	pool, err := sql.Open("sqlite", dsn(uri, q, "foreign_keys(0)", "journal_mode(WAL)"))
	if err != nil {
		return err
	}
	pool.SetMaxOpenConns(1)
	defer func() { err = errors.Join(err, pool.Close()) }()
	err = connect(ctx, pool, busyTimeout)
	if err == nil {
		err = migrate(ctx, pool, dir, log)
	}
	if err != nil {
		return fmt.Errorf("migrate database: %w", err)
	}
	return nil
}

// connect opens the connection of pool, which switches a new file to WAL mode.
// That switch upgrades a read lock to a write lock, so SQLite fails at once,
// ignoring busy_timeout, while another process writes to the file. Waiting
// is therefore done here. Once a file is in WAL mode, connecting needs no lock
// upgrade.
func connect(ctx context.Context, pool *sql.DB, wait time.Duration) error {
	deadline := time.Now().Add(wait)
	for {
		err := pool.PingContext(ctx)
		var e *sqlite.Error
		if !errors.As(err, &e) || e.Code()&0xff != sqlite3.SQLITE_BUSY || time.Now().After(deadline) {
			return err
		}
		select {
		case <-ctx.Done():
			return errors.Join(ctx.Err(), err)
		case <-time.After(5 * time.Millisecond):
		}
	}
}

func migrate(ctx context.Context, pool *sql.DB, dir fs.FS, log *slog.Logger) error {
	list, err := loadMigrations(dir)
	if err != nil {
		return err
	}
	if _, err := pool.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		name TEXT NOT NULL,
		checksum TEXT NOT NULL,
		applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	)`); err != nil {
		return err
	}
	known := map[int]bool{}
	for _, m := range list {
		known[m.version] = true
		if err := writeTx(ctx, pool, func(tx *sql.Tx) error { return apply(ctx, tx, m, log) }); err != nil {
			return fmt.Errorf("%s: %w", m.name, err)
		}
	}
	return warnUnknown(ctx, pool, known, log)
}

// apply runs m unless it is recorded. The check is in the same transaction, so
// two processes starting together do not both apply it.
func apply(ctx context.Context, tx *sql.Tx, m migration, log *slog.Logger) error {
	var name, checksum string
	err := tx.QueryRowContext(ctx, "SELECT name, checksum FROM schema_migrations WHERE version = ?", m.version).Scan(&name, &checksum)
	switch {
	case err == nil && (name != m.name || checksum != m.checksum):
		return fmt.Errorf("differs from the version applied to this database (%s); add a new migration instead of changing it", name)
	case err == nil:
		return nil
	case !errors.Is(err, sql.ErrNoRows):
		return err
	}
	if _, err := tx.ExecContext(ctx, m.sql); err != nil {
		return err
	}
	if err := checkForeignKeys(ctx, tx); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)", m.version, m.name, m.checksum); err != nil {
		return err
	}
	log.InfoContext(ctx, "applying migration", "name", m.name)
	return nil
}

func checkForeignKeys(ctx context.Context, tx *sql.Tx) error {
	var table, parent string
	err := tx.QueryRowContext(ctx, `SELECT "table", parent FROM pragma_foreign_key_check LIMIT 1`).Scan(&table, &parent)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return fmt.Errorf("leaves rows in %s that refer to missing rows in %s", table, parent)
}

// warnUnknown logs migrations of a newer release. They are not an error, so
// that a release can be rolled back.
func warnUnknown(ctx context.Context, pool *sql.DB, known map[int]bool, log *slog.Logger) error {
	rows, err := pool.QueryContext(ctx, "SELECT version, name FROM schema_migrations ORDER BY version")
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var version int
		var name string
		if err := rows.Scan(&version, &name); err != nil {
			return err
		}
		if !known[version] {
			log.WarnContext(ctx, "database has a migration this build does not know", "name", name)
		}
	}
	return rows.Err()
}
