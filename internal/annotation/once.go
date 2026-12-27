package annotation

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"regexp"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// keyHeader names a creation, so that sending it again creates nothing
// (PRD D53). It is a header and not a field, because older servers ignore it.
const keyHeader = "Idempotency-Key"

var validKey = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

// errGone means that the annotation was created by an earlier request with the
// same key, and cannot be read any more.
var errGone = errors.New("annotation was deleted")

// key returns the idempotency key of the request, "" = none.
func (c *checker) key(r *http.Request) string {
	values := r.Header.Values(keyHeader)
	switch {
	case len(values) == 0:
		return ""
	case len(values) > 1 || !validKey.MatchString(values[0]):
		c.fail(keyHeader, "harus 8 sampai 64 karakter dari A-Z, a-z, 0-9, _ dan -")
		return ""
	}
	return values[0]
}

// creation is what a key stands for.
type creation struct {
	key    string // "" = none
	kind   string // of table annotation_keys
	userID int64
	bookID int64 // of the request
}

// once runs create and remembers the key, both in tx. If the key is known, it
// returns the annotation of that time as it is now, or errGone. The content of
// the request does not matter then.
//
// The book of the request comes first: a book that the user cannot see gives the
// same answer whether the key is known, unknown or that of something deleted. For
// the same reason errGone does not say why get finds nothing.
func once[T any](ctx context.Context, tx *sql.Tx, c creation,
	get func(ctx context.Context, q db.Queryer, userID, id int64) (T, error),
	create func() (item T, id int64, created bool, err error),
) (item T, created bool, err error) {
	if c.key == "" {
		item, _, created, err = create()
		return item, created, err
	}
	if _, err = pageCount(ctx, tx, access.Viewer(c.userID), c.bookID); err != nil {
		return item, false, err
	}
	var kind string
	var id int64
	err = tx.QueryRowContext(ctx, "SELECT kind, item_id FROM annotation_keys WHERE user_id = ? AND key = ?", c.userID, c.key).Scan(&kind, &id)
	switch {
	case err == nil && kind != c.kind:
		return item, false, &invalidError{fields: map[string]string{keyHeader: "sudah dipakai untuk jenis anotasi lain"}}
	case err == nil:
		if item, err = get(ctx, tx, c.userID, id); errors.Is(err, sql.ErrNoRows) {
			err = errGone
		}
		return item, false, err
	case !errors.Is(err, sql.ErrNoRows):
		return item, false, err
	}
	if item, id, created, err = create(); err != nil {
		return item, false, err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO annotation_keys (user_id, key, kind, item_id) VALUES (?, ?, ?, ?)", c.userID, c.key, c.kind, id)
	return item, created, err
}

// createdStatus is 201, or 200 if there was nothing to create.
func createdStatus(created bool) int {
	if created {
		return http.StatusCreated
	}
	return http.StatusOK
}
