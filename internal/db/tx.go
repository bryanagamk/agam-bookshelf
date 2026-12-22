package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync/atomic"

	"modernc.org/sqlite"
)

// errTxEnded reports a transaction that ended before its function returned.
var errTxEnded = errors.New("transaction ended early and nothing was saved: " +
	"SQLite rolled it back after an interrupted statement or a serious error, or a statement was COMMIT, END or ROLLBACK")

// guard keeps a write transaction all-or-nothing.
//
// SQLite rolls back the whole transaction when a writing statement is
// interrupted (its context is cancelled) or fails badly (disk full).
// database/sql does not know this: if the caller ignores the error, the
// following statements would each commit on their own. The commit hook refuses
// every commit except the final one.
type guard struct{ mayCommit, rolledBack atomic.Bool }

func (g *guard) attach(conn *sql.Conn) error {
	return conn.Raw(func(c any) error {
		h, ok := c.(sqlite.HookRegisterer)
		if !ok {
			return fmt.Errorf("%T has no hooks", c)
		}
		h.RegisterCommitHook(func() int32 {
			if g.mayCommit.Load() {
				return 0
			}
			return 1 // turns the commit into a rollback
		})
		h.RegisterRollbackHook(func() { g.rolledBack.Store(true) })
		return nil
	})
}

func detach(conn *sql.Conn) {
	// Fails only if the connection is gone, and its hooks with it.
	_ = conn.Raw(func(c any) error {
		if h, ok := c.(sqlite.HookRegisterer); ok {
			h.RegisterCommitHook(nil)
			h.RegisterRollbackHook(nil)
		}
		return nil
	})
}

// writeTx runs fn in a transaction on the single connection of pool.
func writeTx(ctx context.Context, pool *sql.DB, fn func(tx *sql.Tx) error) error {
	conn, err := pool.Conn(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = conn.Close() }() // back to the pool
	var g guard
	if err := g.attach(conn); err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer detach(conn)
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }() // no effect after Commit; also runs on panic

	err = fn(tx)
	// A cancelled ctx also rolls back, but needs no explanation.
	if g.rolledBack.Load() && ctx.Err() == nil {
		return errors.Join(errTxEnded, err)
	}
	if err != nil {
		return err
	}
	g.mayCommit.Store(true)
	return commit(ctx, tx)
}

// readTx runs fn in a read-only transaction.
func readTx(ctx context.Context, pool *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := pool.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := fn(tx); err != nil {
		return err
	}
	return commit(ctx, tx)
}

func commit(ctx context.Context, tx *sql.Tx) error {
	err := tx.Commit()
	if err == nil {
		return nil
	}
	// After a cancellation database/sql may already have rolled back, and then
	// reports only that the transaction is done.
	if ctx.Err() != nil && !errors.Is(err, ctx.Err()) {
		err = errors.Join(ctx.Err(), err)
	}
	return fmt.Errorf("commit transaction: %w", err)
}

// Savepoint runs fn inside the transaction tx and undoes only the changes of fn
// if it fails. Use it to skip a bad item and keep the others:
//
//	for _, item := range items {
//		err := db.Savepoint(ctx, tx, func() error { return insert(ctx, tx, item) })
//		switch {
//		case db.IsUniqueViolation(err): // report the item and go on
//		case err != nil:
//			return err // anything unexpected ends the whole Write
//		}
//	}
//
// Skip only errors you know. After a cancelled statement or a full disk the
// whole transaction is gone; continuing is safe, but Write will then fail.
func Savepoint(ctx context.Context, tx *sql.Tx, fn func() error) error {
	if _, err := tx.ExecContext(ctx, "SAVEPOINT sp"); err != nil {
		return err
	}
	err := fn()
	if err == nil {
		_, err = tx.ExecContext(ctx, "RELEASE sp")
		return err
	}
	// Also undo when fn failed because ctx was cancelled.
	if _, undoErr := tx.ExecContext(context.WithoutCancel(ctx), "ROLLBACK TO sp; RELEASE sp"); undoErr != nil {
		return errors.Join(err, undoErr)
	}
	return err
}
