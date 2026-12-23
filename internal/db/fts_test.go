package db_test

import (
	"database/sql"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

func search(t testing.TB, d *db.DB, index, query string) []int64 {
	t.Helper()
	rows, err := d.Read().QueryContext(ctx, "SELECT rowid FROM "+index+" WHERE "+index+" MATCH ? ORDER BY rowid", query)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	ids := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return ids
}

func wantIDs(t testing.TB, d *db.DB, index, query string, want ...int64) {
	t.Helper()
	if got := search(t, d, index, query); !slices.Equal(got, want) {
		t.Errorf("%s %q = %v, want %v", index, query, got, want)
	}
}

// seed creates users 1-2 and books 1-2. Each user has a highlight with a note,
// a page note, a bookmark, progress and a shelf on each book. All texts of user
// u on book b contain the words "sharedu<u>" and "sharedb<b>".
func seed(t testing.TB, d *db.DB) {
	t.Helper()
	write(t, d, func(tx *sql.Tx) error {
		insert := func(index *db.FTS, query string, args ...any) error {
			res, err := tx.ExecContext(ctx, query, args...)
			if err != nil || index == nil {
				return err
			}
			id, err := res.LastInsertId()
			if err != nil {
				return err
			}
			return index.Insert(ctx, tx, id)
		}
		var errs []error
		do := func(err error) { errs = append(errs, err) }
		do(insert(nil, "INSERT INTO tags (id, name) VALUES (1, 'go')"))
		do(insert(nil, "INSERT INTO authors (id, name) VALUES (1, 'Martin')"))
		for id := 1; id <= 2; id++ {
			do(insert(nil, "INSERT INTO users (id, email, password_hash) VALUES (?1, 'u' || ?1, 'x')", id))
			// description NULL: the column allows it.
			do(insert(&db.BooksFTS, `INSERT INTO books (id, title, description, storage_key, file_size_bytes, file_sha256, page_count, authors_text)
				VALUES (?1, 'Arsitektur sharedb' || ?1, NULL, 'k', 1, 'sha' || ?1, 10, 'Martin')`, id))
			do(insert(nil, "INSERT INTO book_tags VALUES (?, 1)", id))
			do(insert(nil, "INSERT INTO book_authors VALUES (?, 1)", id))
		}
		for u := 1; u <= 2; u++ {
			do(insert(nil, "INSERT INTO sessions (id, user_id, expires_at) VALUES ('s' || ?1, ?1, CURRENT_TIMESTAMP)", u))
			do(insert(nil, "INSERT INTO shelves (id, user_id, name) VALUES (?1, ?1, 'rak')", u))
			for b := 1; b <= 2; b++ {
				h := (u-1)*2 + b // highlight ids: u1 = 1, 2; u2 = 3, 4
				text := "'sharedu' || ?1 || ' sharedb' || ?2"
				do(insert(&db.HighlightsFTS, "INSERT INTO highlights (id, user_id, book_id, page, quote, rects) VALUES (?3, ?1, ?2, 1, "+text+", '[]')", u, b, h))
				do(insert(&db.NotesFTS, "INSERT INTO notes (id, user_id, book_id, highlight_id, page, body) VALUES (?3, ?1, ?2, ?3, 1, "+text+")", u, b, h))
				do(insert(&db.NotesFTS, "INSERT INTO notes (id, user_id, book_id, page, body) VALUES (?3 + 10, ?1, ?2, 1, "+text+")", u, b, h))
				do(insert(nil, "INSERT INTO bookmarks (user_id, book_id, page) VALUES (?, ?, 1)", u, b))
				do(insert(nil, "INSERT INTO reading_progress (user_id, book_id, client_updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)", u, b))
				do(insert(nil, "INSERT INTO shelf_books VALUES (?, ?)", u, b))
			}
		}
		return errors.Join(errs...)
	})
	dbtest.CheckFTS(t, d)
}

func wantCounts(t testing.TB, d *db.DB, want map[string]int) {
	t.Helper()
	for table, n := range want {
		if got := count(t, d, table); got != n {
			t.Errorf("%s has %d rows, want %d", table, got, n)
		}
	}
}

func TestFTSInsertAndUpdate(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	wantIDs(t, d, "books_fts", "arsitek*", 1, 2)
	wantIDs(t, d, "books_fts", "authors_text:martin", 1, 2)

	write(t, d, func(tx *sql.Tx) error {
		return db.BooksFTS.Update(ctx, tx, 1, func() error {
			_, err := tx.ExecContext(ctx, "UPDATE books SET title = 'Café Bersih', description = 'x', tags_text = 'golang' WHERE id = 1")
			return err
		})
	})
	wantIDs(t, d, "books_fts", "arsitektur", 2)
	wantIDs(t, d, "books_fts", "cafe", 1) // remove_diacritics
	wantIDs(t, d, "books_fts", "golang", 1)

	for _, x := range []struct {
		index  db.FTS
		update string
	}{
		{db.HighlightsFTS, "UPDATE highlights SET quote = 'baru' WHERE id = 1"},
		{db.NotesFTS, "UPDATE notes SET body = 'baru' WHERE id = 1"},
	} {
		write(t, d, func(tx *sql.Tx) error {
			return x.index.Update(ctx, tx, 1, func() error { _, err := tx.ExecContext(ctx, x.update); return err })
		})
	}
	wantIDs(t, d, "highlights_fts", "baru", 1)
	wantIDs(t, d, "highlights_fts", "sharedu1", 2)
	wantIDs(t, d, "notes_fts", "baru", 1)
	dbtest.CheckFTS(t, d)
}

func TestFTSFailuresRollBack(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	boom := errors.New("boom")
	err := d.Write(ctx, func(tx *sql.Tx) error {
		return db.BooksFTS.Update(ctx, tx, 1, func() error { return boom })
	})
	if !errors.Is(err, boom) {
		t.Errorf("err = %v, want boom", err)
	}
	for name, fn := range map[string]func(tx *sql.Tx) error{
		"insert": func(tx *sql.Tx) error { return db.BooksFTS.Insert(ctx, tx, 99) },
		"update": func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 99, func() error { t.Error("change called"); return nil })
		},
		"delete book":      func(tx *sql.Tx) error { return db.DeleteBook(ctx, tx, 99) },
		"delete user":      func(tx *sql.Tx) error { return db.DeleteUser(ctx, tx, 99) },
		"delete highlight": func(tx *sql.Tx) error { return db.DeleteHighlight(ctx, tx, 99) },
		"delete note":      func(tx *sql.Tx) error { return db.DeleteNote(ctx, tx, 99) },
	} {
		if err := d.Write(ctx, fn); !errors.Is(err, sql.ErrNoRows) {
			t.Errorf("%s of a missing row: %v, want ErrNoRows", name, err)
		}
	}
	wantIDs(t, d, "books_fts", "arsitektur", 1, 2)
	dbtest.CheckFTS(t, d)
}

func TestDeleteBookCascades(t *testing.T) {
	eachKind(t, func(t *testing.T, d *db.DB) {
		seed(t, d)
		write(t, d, func(tx *sql.Tx) error { return db.DeleteBook(ctx, tx, 1) })
		wantCounts(t, d, map[string]int{
			"books": 1, "highlights": 2, "notes": 4, "bookmarks": 2, "reading_progress": 2, "shelf_books": 2, "book_tags": 1, "book_authors": 1,
			"users": 2, "shelves": 2, "tags": 1, "authors": 1, "sessions": 2,
		})
		wantIDs(t, d, "books_fts", "arsitektur", 2)
		wantIDs(t, d, "highlights_fts", "sharedb1")
		wantIDs(t, d, "highlights_fts", "sharedb2", 2, 4)
		wantIDs(t, d, "notes_fts", "sharedb1")
		wantIDs(t, d, "notes_fts", "sharedb2", 2, 4, 12, 14)
		dbtest.CheckFTS(t, d)
	})
}

func TestDeleteUserCascades(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	// Not possible through the API, but the schema allows a note of user 2 on a
	// highlight of user 1. It goes with the highlight.
	exec(t, d, "UPDATE notes SET highlight_id = NULL WHERE id = 1")
	exec(t, d, "UPDATE notes SET highlight_id = 1 WHERE id = 13")
	write(t, d, func(tx *sql.Tx) error { return db.DeleteUser(ctx, tx, 1) })
	wantCounts(t, d, map[string]int{
		"users": 1, "sessions": 1, "highlights": 2, "notes": 3, "bookmarks": 2, "reading_progress": 2, "shelves": 1, "shelf_books": 2,
		"books": 2,
	})
	wantIDs(t, d, "highlights_fts", "sharedu1")
	wantIDs(t, d, "highlights_fts", "sharedu2", 3, 4)
	wantIDs(t, d, "notes_fts", "sharedu1")
	wantIDs(t, d, "notes_fts", "sharedu2", 3, 4, 14)
	dbtest.CheckFTS(t, d)
}

func TestDeleteHighlightAndNote(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	write(t, d, func(tx *sql.Tx) error { return db.DeleteHighlight(ctx, tx, 1) })
	wantIDs(t, d, "highlights_fts", "sharedu1", 2)
	wantIDs(t, d, "notes_fts", "sharedu1", 2, 11, 12)
	write(t, d, func(tx *sql.Tx) error { return db.DeleteNote(ctx, tx, 2) })
	wantIDs(t, d, "highlights_fts", "sharedu1", 2)
	wantIDs(t, d, "notes_fts", "sharedu1", 11, 12)
	dbtest.CheckFTS(t, d)
}

// Wrong use must fail, and must leave table and index as they were even if the
// caller ignores the error.
func TestFTSMisuse(t *testing.T) {
	noteSQL := func(tx *sql.Tx, query string) error { _, err := tx.ExecContext(ctx, query); return err }
	const setBody = "UPDATE notes SET body = 'baru' WHERE id = 11"
	for name, tt := range map[string]struct {
		fn   func(tx *sql.Tx) error
		want string
	}{
		"insert twice": {func(tx *sql.Tx) error { return db.NotesFTS.Insert(ctx, tx, 11) }, "already indexed"},
		"nested update": {func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 11, func() error {
				return db.NotesFTS.Update(ctx, tx, 11, func() error { return noteSQL(tx, setBody) })
			})
		}, "not indexed"},
		"insert in change": {func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 11, func() error {
				return errors.Join(noteSQL(tx, setBody), db.NotesFTS.Insert(ctx, tx, 11))
			})
		}, "already indexed"},
		"delete in change": {func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 11, func() error { return db.DeleteNote(ctx, tx, 11) })
		}, "deleted or renumbered"},
		"delete of the parent in change": {func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 1, func() error { return db.DeleteHighlight(ctx, tx, 1) })
		}, "deleted or renumbered"},
		"new id in change": {func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 11, func() error { return noteSQL(tx, "UPDATE notes SET id = 500 WHERE id = 11") })
		}, "deleted or renumbered"},
		"failed change": {func(tx *sql.Tx) error {
			return db.NotesFTS.Update(ctx, tx, 11, func() error {
				return errors.Join(noteSQL(tx, setBody), noteSQL(tx, "UPDATE notes SET highlight_id = 999 WHERE id = 11"))
			})
		}, "FOREIGN KEY"},
	} {
		t.Run(name, func(t *testing.T) {
			d := dbtest.New(t)
			seed(t, d)
			write(t, d, func(tx *sql.Tx) error {
				if err := tt.fn(tx); err == nil || !strings.Contains(err.Error(), tt.want) || errors.Is(err, sql.ErrNoRows) {
					t.Errorf("err = %v, want %q", err, tt.want)
				}
				return nil // ignored
			})
			dbtest.CheckFTS(t, d)
			wantIDs(t, d, "notes_fts", "sharedu1", 1, 2, 11, 12)
			wantIDs(t, d, "notes_fts", "baru")
		})
	}
}

func TestFTSRowThatWasNeverIndexed(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	exec(t, d, "INSERT INTO notes (id, user_id, book_id, page, body) VALUES (77, 1, 1, 1, 'lupa')")
	err := d.Write(ctx, func(tx *sql.Tx) error {
		return db.NotesFTS.Update(ctx, tx, 77, func() error { t.Error("change called"); return nil })
	})
	if err == nil || !strings.Contains(err.Error(), "row 77 is not indexed") {
		t.Errorf("err = %v", err)
	}
	// Deleting still works, and repairs the index.
	write(t, d, func(tx *sql.Tx) error { return db.DeleteBook(ctx, tx, 1) })
	dbtest.CheckFTS(t, d)
	wantCounts(t, d, map[string]int{"notes": 4})
}

// Shows that the check used above does notice a delete that skips the helpers.
func TestPlainDeleteCorruptsIndex(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	exec(t, d, "DELETE FROM books WHERE id = 1")
	for _, index := range []string{"books_fts", "highlights_fts", "notes_fts"} {
		err := d.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "INSERT INTO "+index+"("+index+", rank) VALUES('integrity-check', 1)")
			return err
		})
		if err == nil {
			t.Errorf("%s: integrity check passed after a plain DELETE", index)
		}
	}
}

func TestFTSInsertAll(t *testing.T) {
	d := dbtest.New(t)
	seed(t, d)
	insert := func(tx *sql.Tx, ids ...int64) {
		t.Helper()
		for _, id := range ids {
			if _, err := tx.ExecContext(ctx, "INSERT INTO notes (id, user_id, book_id, page, body) VALUES (?, 1, 1, 1, 'massal')", id); err != nil {
				t.Fatal(err)
			}
		}
	}
	for name, ids := range map[string][]int64{
		"already indexed": {101, 1}, "listed twice": {101, 101}, "missing": {101, 999},
	} {
		err := d.Write(ctx, func(tx *sql.Tx) error {
			insert(tx, 101)
			return db.NotesFTS.InsertAll(ctx, tx, ids)
		})
		if err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	dbtest.CheckFTS(t, d)
	write(t, d, func(tx *sql.Tx) error {
		insert(tx, 101, 102, 103)
		return errors.Join(db.NotesFTS.InsertAll(ctx, tx, nil), db.NotesFTS.InsertAll(ctx, tx, []int64{103, 101}), db.NotesFTS.Insert(ctx, tx, 102))
	})
	wantIDs(t, d, "notes_fts", "massal", 101, 102, 103)
	write(t, d, func(tx *sql.Tx) error { return db.DeleteNote(ctx, tx, 103) })
	wantIDs(t, d, "notes_fts", "massal", 101, 102)
	dbtest.CheckFTS(t, d)
}
