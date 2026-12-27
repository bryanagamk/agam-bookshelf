package access_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

func TestWhoSeesABook(t *testing.T) {
	d, ctx := dbtest.New(t), context.Background()
	exec := func(query string) {
		t.Helper()
		if err := d.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, query)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	// check wants the ids of the books that each viewer sees, of 1 to 4 (4 does not
	// exist), by both forms of the rule.
	check := func(when string, want map[access.Viewer][]bool) {
		t.Helper()
		for viewer, books := range want {
			for i, sees := range books {
				id := int64(i + 1)
				err := access.CheckBook(ctx, d.Read(), viewer, id)
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					t.Fatal(err)
				}
				var listed bool
				if err := d.Read().QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM books b WHERE b.id = ? AND "+access.Visible(viewer, "b.id")+")", id).Scan(&listed); err != nil {
					t.Fatal(err)
				}
				if (err == nil) != sees || listed != sees {
					t.Errorf("%s, user %d, book %d: CheckBook %v, listed %v, want %v", when, viewer, id, err, listed, sees)
				}
			}
		}
	}
	exec(`INSERT INTO users (id, email, password_hash, role) VALUES (1, 'a', '', 'admin'), (2, 'b', '', 'contributor'), (3, 'c', '', 'contributor'), (4, 'd', '', 'reader');
		INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count, uploaded_by) VALUES
			(1, 'Lama', 'k', 1, 'x1', 1, NULL), (2, 'Punya 2', 'k', 1, 'x2', 1, 2), (3, 'Punya 1', 'k', 1, 'x3', 1, 1)`)
	all, public := []bool{true, true, true, false}, []bool{true, false, true, false}
	check("by default", map[access.Viewer][]bool{0: all, 1: all, 2: all, 3: all, 4: all})
	exec("UPDATE books SET is_private = 1 WHERE id = 2")
	check("private", map[access.Viewer][]bool{0: public, 1: all, 2: all, 3: public, 4: public, 99: public})
	exec("UPDATE users SET role = 'reader' WHERE id = 2; UPDATE users SET role = 'admin' WHERE id = 3")
	check("other roles", map[access.Viewer][]bool{1: all, 2: all, 3: all, 4: public})
	exec("DELETE FROM users WHERE id = 2")
	check("without uploader", map[access.Viewer][]bool{0: public, 1: all, 2: public, 3: all, 4: public})
	exec("UPDATE books SET is_private = 0")
	check("public again", map[access.Viewer][]bool{0: all, 1: all, 3: all, 4: all})
}
