package catalog

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"slices"
	"strings"

	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Name is an author, tag or series with its number of books.
type Name struct {
	ID        int64  `json:"id,omitempty"` // a series has none
	Name      string `json:"name"`
	BookCount int64  `json:"book_count"`
}

// NamePage is a page of names.
type NamePage struct {
	Items      []Name  `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// The queries for names, all of which have at least one book.
const (
	authorNames = "SELECT a.id, a.name, count(*) FROM book_authors ba JOIN authors a ON a.id = ba.author_id GROUP BY a.id"
	tagNames    = "SELECT t.id, t.name, count(*) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id GROUP BY t.id"
	seriesNames = "SELECT 0, series, count(*) FROM books WHERE series <> '' GROUP BY series"
)

// listNames returns the names that begin with prefix, sorted by name. Both
// ignore case.
//
// It reads all names, a few thousand short rows at most, because SQLite can
// ignore case only for ASCII letters.
func listNames(ctx context.Context, tx db.Queryer, query, prefix, cur string, limit int) (NamePage, error) {
	prefix = fold(strings.TrimSpace(prefix))
	fp := fingerprint(query, prefix)
	after, err := decodeCursor(cur, fp)
	if err != nil {
		return NamePage{}, err
	}
	type entry struct {
		Name
		pos cursor
	}
	var list []entry
	err = each(ctx, tx, func(rows *sql.Rows) error {
		var e entry
		if err := rows.Scan(&e.ID, &e.Name.Name, &e.BookCount); err != nil {
			return err
		}
		key := fold(e.Name.Name)
		if !strings.HasPrefix(key, prefix) {
			return nil
		}
		e.pos = cursor{firstRunes(key, keyRunes), uint64(e.ID)} //nolint:gosec // G115: a row id is positive
		if e.ID == 0 {
			sum := sha256.Sum256([]byte(e.Name.Name))
			e.pos.id = binary.BigEndian.Uint64(sum[:])
		}
		if after == nil || e.pos.compare(*after) > 0 {
			list = append(list, e)
		}
		return nil
	}, query)
	if err != nil {
		return NamePage{}, err
	}
	slices.SortFunc(list, func(a, b entry) int { return a.pos.compare(b.pos) })

	page := NamePage{Items: []Name{}}
	if len(list) > limit {
		list = list[:limit]
		next := list[limit-1].pos.encode(fp)
		page.NextCursor = &next
	}
	for _, e := range list {
		page.Items = append(page.Items, e.Name)
	}
	return page, nil
}

func (c cursor) compare(d cursor) int {
	return cmp.Or(strings.Compare(c.key, d.key), cmp.Compare(c.id, d.id))
}

// fold makes names that differ only in case, or in how accents are encoded,
// equal.
func fold(s string) string { return strings.ToLower(norm.NFC.String(s)) }

func firstRunes(s string, n int) string {
	for i := range s {
		if n == 0 {
			return s[:i]
		}
		n--
	}
	return s
}
