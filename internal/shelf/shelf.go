// Package shelf serves the shelves of the users (/api/shelves).
//
// Users change only their own shelves. The public shelves of others can be read;
// their private ones look as if they did not exist. Admins have no other rights.
package shelf

import (
	"context"
	"database/sql"
	"errors"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

const maxName = 100 // characters

// Shelf is the Shelf schema of the API, as seen by one user.
type Shelf struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	IsPublic  bool   `json:"is_public"`
	Owner     Owner  `json:"owner"`
	IsOwner   bool   `json:"is_owner"`
	BookCount int64  `json:"book_count"`
}

// Owner is the UserRef schema of the API.
type Owner struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"display_name"`
}

var (
	errNoUser   = errors.New("the user does not exist")
	errNotOwner = errors.New("the shelf belongs to another user")
)

// checkUser returns errNoUser if the user was deleted after the session was
// checked. Every transaction begins with it.
func checkUser(ctx context.Context, tx *sql.Tx, userID int64) error {
	var exists bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM users WHERE id = ?)", userID).Scan(&exists)
	if err == nil && !exists {
		err = errNoUser
	}
	return err
}

// visible selects the shelves that user ?1 may see.
const visible = `SELECT s.id, s.name, s.is_public, u.id, u.display_name, s.user_id = ?1,
		(SELECT count(*) FROM shelf_books sb WHERE sb.shelf_id = s.id)
	FROM shelves s JOIN users u ON u.id = s.user_id
	WHERE (s.user_id = ?1 OR s.is_public)`

func scan(row interface{ Scan(...any) error }) (s Shelf, err error) {
	err = row.Scan(&s.ID, &s.Name, &s.IsPublic, &s.Owner.ID, &s.Owner.DisplayName, &s.IsOwner, &s.BookCount)
	return s, err
}

// list returns the shelves of the user by name, then the public ones of others
// by owner and name.
func list(ctx context.Context, tx *sql.Tx, userID int64) ([]Shelf, error) {
	rows, err := tx.QueryContext(ctx, visible+` ORDER BY s.user_id <> ?1, u.display_name COLLATE NOCASE, u.id,
		s.name COLLATE NOCASE, s.id`, userID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	shelves := []Shelf{}
	for rows.Next() {
		s, err := scan(rows)
		if err != nil {
			return nil, err
		}
		shelves = append(shelves, s)
	}
	return shelves, rows.Err()
}

// get returns sql.ErrNoRows if the user cannot see such a shelf.
func get(ctx context.Context, tx *sql.Tx, userID, id int64) (Shelf, error) {
	return scan(tx.QueryRowContext(ctx, visible+" AND s.id = ?2", userID, id))
}

// checkOwner returns sql.ErrNoRows as get does, or errNotOwner.
func checkOwner(ctx context.Context, tx *sql.Tx, userID, id int64) error {
	s, err := get(ctx, tx, userID, id)
	if err == nil && !s.IsOwner {
		err = errNotOwner
	}
	return err
}

// create fails with a unique violation if the user has a shelf with this name.
func create(ctx context.Context, tx *sql.Tx, userID int64, name string, public bool) (Shelf, error) {
	res, err := tx.ExecContext(ctx, "INSERT INTO shelves (user_id, name, is_public) VALUES (?, ?, ?)", userID, name, public)
	if err != nil {
		return Shelf{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Shelf{}, err
	}
	return get(ctx, tx, userID, id)
}

// update changes the values that are not nil. It fails like checkOwner and create.
func update(ctx context.Context, tx *sql.Tx, userID, id int64, name *string, public *bool) (Shelf, error) {
	if err := checkOwner(ctx, tx, userID, id); err != nil {
		return Shelf{}, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE shelves SET name = coalesce(?, name), is_public = coalesce(?, is_public) WHERE id = ?",
		name, public, id); err != nil {
		return Shelf{}, err
	}
	return get(ctx, tx, userID, id)
}

// remove deletes the shelf, but not its books.
func remove(ctx context.Context, tx *sql.Tx, userID, id int64) error {
	if err := checkOwner(ctx, tx, userID, id); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM shelves WHERE id = ?", id)
	return err
}

// addBook does nothing if the book is on the shelf. The error is sql.ErrNoRows if
// there is no such shelf or book.
func addBook(ctx context.Context, tx *sql.Tx, userID, id, bookID int64) error {
	if err := checkOwner(ctx, tx, userID, id); err != nil {
		return err
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT 1 FROM books WHERE id = ?", bookID).Scan(&exists); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO shelf_books (shelf_id, book_id) VALUES (?, ?) ON CONFLICT DO NOTHING", id, bookID)
	return err
}

// removeBook does nothing if the book is not on the shelf, or was deleted.
func removeBook(ctx context.Context, tx *sql.Tx, userID, id, bookID int64) error {
	if err := checkOwner(ctx, tx, userID, id); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM shelf_books WHERE shelf_id = ? AND book_id = ?", id, bookID)
	return err
}

// view and write run fn in a transaction in which the user exists.
func view(ctx context.Context, d *db.DB, userID int64, fn func(tx *sql.Tx) error) error {
	return d.View(ctx, checked(ctx, userID, fn))
}

func write(ctx context.Context, d *db.DB, userID int64, fn func(tx *sql.Tx) error) error {
	return d.Write(ctx, checked(ctx, userID, fn))
}

func checked(ctx context.Context, userID int64, fn func(tx *sql.Tx) error) func(tx *sql.Tx) error {
	return func(tx *sql.Tx) error {
		if err := checkUser(ctx, tx, userID); err != nil {
			return err
		}
		return fn(tx)
	}
}
