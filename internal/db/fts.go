package db

import (
	"context"
	"database/sql"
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
//	INSERT  then FTS.Insert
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

// Insert indexes a row that was just inserted.
func (f FTS) Insert(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := f.exists(ctx, tx, id); err != nil {
		return err
	}
	return f.add(ctx, tx, id)
}

// Update runs change, which may update the row id, and brings the index up to
// date. It returns sql.ErrNoRows without calling change if there is no such
// row. It is only needed if change touches an indexed column (for books: title,
// description, authors_text, tags_text, series).
func (f FTS) Update(ctx context.Context, tx *sql.Tx, id int64, change func() error) error {
	if err := f.exists(ctx, tx, id); err != nil {
		return err
	}
	if err := f.remove(ctx, tx, "id = ?1", id); err != nil {
		return err
	}
	if err := change(); err != nil {
		return err
	}
	return f.add(ctx, tx, id)
}

func (f FTS) exists(ctx context.Context, tx *sql.Tx, id int64) error {
	var one int
	return tx.QueryRowContext(ctx, f.sql("SELECT 1 FROM {table} WHERE id = ?"), id).Scan(&one)
}

func (f FTS) add(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, f.sql("INSERT INTO {table}_fts(rowid, {columns}) SELECT id, {columns} FROM {table} WHERE id = ?"), id)
	return err
}

// remove takes the rows matching where (a constant condition on ?1) out of the
// index. They must still have their indexed text.
func (f FTS) remove(ctx context.Context, tx *sql.Tx, where string, id int64) error {
	_, err := tx.ExecContext(ctx, f.sql("INSERT INTO {table}_fts({table}_fts, rowid, {columns}) SELECT 'delete', id, {columns} FROM {table} WHERE ")+where, id)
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
}
