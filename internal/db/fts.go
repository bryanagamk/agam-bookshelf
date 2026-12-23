package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// FTS keeps one full-text index in step with its table.
//
// The indexes are FTS5 external content tables: they hold no copy of the text,
// so removing a row from the index needs the exact text that was indexed. That
// text must be read before the row changes, and a cascading delete never
// reaches the index at all. The helpers in this file take care of both, provided
// that every row is indexed exactly once:
//
//	INSERT  then FTS.Insert, or FTS.InsertAll for many rows
//	UPDATE  inside FTS.Update
//	DELETE  with DeleteBook, DeleteUser, DeleteHighlight or DeleteNote
//
// Do not use INSERT OR REPLACE or upserts on these tables. If a helper fails,
// return its error from Write so that everything is rolled back.
type FTS struct{ table, columns string }

// The full-text indexes books_fts, highlights_fts and notes_fts.
var (
	BooksFTS      = FTS{"books", "title, description, authors_text, tags_text, series"}
	HighlightsFTS = FTS{"highlights", "quote"}
	NotesFTS      = FTS{"notes", "body"}
)

// sql fills in the (constant) table and column names.
func (f FTS) sql(query string) string {
	return strings.NewReplacer("{table}", f.table, "{columns}", f.columns).Replace(query)
}

// Insert indexes a row that was just inserted. It fails if the row is already
// indexed.
func (f FTS) Insert(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := f.check(ctx, tx, id, false); err != nil {
		return err
	}
	return f.add(ctx, tx, id)
}

// InsertAll indexes rows that were just inserted, in one statement. For
// thousands of rows that is over 10 times as fast as Insert for each. It fails
// without indexing any if one of them is already indexed, does not exist or is
// listed twice.
func (f FTS) InsertAll(ctx context.Context, tx *sql.Tx, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	var rows, indexed int
	err = tx.QueryRowContext(ctx, f.sql(`SELECT count(*), count(d.id) FROM {table} AS t LEFT JOIN {table}_fts_docsize AS d ON d.id = t.id
		WHERE t.id IN (SELECT value FROM json_each(?))`), string(list)).Scan(&rows, &indexed)
	switch {
	case err != nil:
		return err
	case rows != len(ids):
		return fmt.Errorf("%s_fts: %d ids for %d rows", f.table, len(ids), rows)
	case indexed != 0:
		return fmt.Errorf("%s_fts: %d rows are already indexed", f.table, indexed)
	}
	_, err = tx.ExecContext(ctx, f.sql(`INSERT INTO {table}_fts(rowid, {columns}) SELECT id, {columns} FROM {table}
		WHERE id IN (SELECT value FROM json_each(?))`), string(list))
	return err
}

// Update runs change, which updates the row id, and brings the index up to
// date. It returns sql.ErrNoRows without calling change if there is no such
// row. If it fails, the row and the index are as before.
//
// It is needed whenever an indexed column changes (for books: title,
// description, authors_text, tags_text, series). change must not delete or
// renumber this row, nor use the helpers of this file on it; Update then fails.
// It cannot notice that change updated the indexed text of another row.
func (f FTS) Update(ctx context.Context, tx *sql.Tx, id int64, change func() error) error {
	return Savepoint(ctx, tx, func() error {
		if err := f.check(ctx, tx, id, true); err != nil {
			return err
		}
		if err := f.remove(ctx, tx, "id = ?1", id); err != nil {
			return err
		}
		if err := change(); err != nil {
			return err
		}
		err := f.check(ctx, tx, id, false)
		if errors.Is(err, sql.ErrNoRows) {
			// Not ErrNoRows: that would look like "not found".
			return fmt.Errorf("%s_fts: row %d was deleted or renumbered during Update", f.table, id)
		}
		if err != nil {
			return err
		}
		return f.add(ctx, tx, id)
	})
}

// check returns sql.ErrNoRows if the row does not exist, and an error if it is
// indexed but should not be or the other way round. FTS5 itself accepts both
// and silently corrupts the index.
func (f FTS) check(ctx context.Context, tx *sql.Tx, id int64, wantIndexed bool) error {
	var indexed bool
	err := tx.QueryRowContext(ctx, f.sql("SELECT EXISTS (SELECT 1 FROM {table}_fts_docsize WHERE id = ?1) FROM {table} WHERE id = ?1"), id).Scan(&indexed)
	switch {
	case err != nil:
		return err
	case indexed && !wantIndexed:
		return fmt.Errorf("%s_fts: row %d is already indexed", f.table, id)
	case !indexed && wantIndexed:
		return fmt.Errorf("%s_fts: row %d is not indexed; call Insert after INSERT, and do not nest Update", f.table, id)
	}
	return nil
}

func (f FTS) add(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, f.sql("INSERT INTO {table}_fts(rowid, {columns}) SELECT id, {columns} FROM {table} WHERE id = ?"), id)
	return err
}

// remove takes the rows matching where (a constant condition on ?1) out of the
// index. They must still have their indexed text. Rows that are not indexed are
// skipped, because removing those would corrupt the index.
func (f FTS) remove(ctx context.Context, tx *sql.Tx, where string, id int64) error {
	_, err := tx.ExecContext(ctx, f.sql(`INSERT INTO {table}_fts({table}_fts, rowid, {columns}) SELECT 'delete', id, {columns} FROM {table}
		WHERE EXISTS (SELECT 1 FROM {table}_fts_docsize AS d WHERE d.id = {table}.id) AND (`)+where+")", id)
	return err
}

// DeleteBook deletes a book and, by cascade, everything attached to it. It
// returns sql.ErrNoRows if there is no such book.
func DeleteBook(ctx context.Context, tx *sql.Tx, id int64) error {
	return deleteRow(ctx, tx, "books", id,
		removal{NotesFTS, "book_id = ?1 OR highlight_id IN (SELECT id FROM highlights WHERE book_id = ?1)"},
		removal{HighlightsFTS, "book_id = ?1"},
		removal{BooksFTS, "id = ?1"})
}

// DeleteUser deletes a user and, by cascade, all their data. It returns
// sql.ErrNoRows if there is no such user.
func DeleteUser(ctx context.Context, tx *sql.Tx, id int64) error {
	return deleteRow(ctx, tx, "users", id,
		removal{NotesFTS, "user_id = ?1 OR highlight_id IN (SELECT id FROM highlights WHERE user_id = ?1)"},
		removal{HighlightsFTS, "user_id = ?1"})
}

// DeleteHighlight deletes a highlight and, by cascade, its note. It returns
// sql.ErrNoRows if there is no such highlight.
func DeleteHighlight(ctx context.Context, tx *sql.Tx, id int64) error {
	return deleteRow(ctx, tx, "highlights", id,
		removal{NotesFTS, "highlight_id = ?1"},
		removal{HighlightsFTS, "id = ?1"})
}

// DeleteNote deletes a note. It returns sql.ErrNoRows if there is no such note.
func DeleteNote(ctx context.Context, tx *sql.Tx, id int64) error {
	return deleteRow(ctx, tx, "notes", id, removal{NotesFTS, "id = ?1"})
}

// removal selects the index rows that a delete is about to orphan.
type removal struct {
	index FTS
	where string
}

func deleteRow(ctx context.Context, tx *sql.Tx, table string, id int64, removals ...removal) error {
	return Savepoint(ctx, tx, func() error {
		for _, r := range removals {
			if err := r.index.remove(ctx, tx, r.where, id); err != nil {
				return err
			}
		}
		res, err := tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE id = ?", id) //nolint:gosec // G202: table is a constant of this file
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err == nil && n == 0 {
			err = sql.ErrNoRows
		}
		return err
	})
}
