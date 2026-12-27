package catalog

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Name is an author, tag, series, publisher or language with its number of
// books. The name of a language is its code.
type Name struct {
	ID        int64  `json:"id,omitempty"` // only authors and tags have one
	Name      string `json:"name"`
	BookCount int64  `json:"book_count"`
}

// NamePage is a page of names.
type NamePage struct {
	Items      []Name  `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// nameQuery is the query for one kind of names, all of which have at least one
// book. {visible:id} stands for the condition on the books to count.
type nameQuery string

const (
	authorNames nameQuery = "SELECT a.id, a.name, count(*) FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE {visible:ba.book_id} GROUP BY a.id"
	tagNames    nameQuery = "SELECT t.id, t.name, count(*) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE {visible:bt.book_id} GROUP BY t.id"
	seriesNames nameQuery = "SELECT 0, series, count(*) FROM books WHERE series <> '' AND {visible:id} GROUP BY series"

	publisherNames nameQuery = "SELECT 0, publisher, count(*) FROM books WHERE publisher <> '' AND {visible:id} GROUP BY publisher"
	languageNames  nameQuery = "SELECT 0, language, count(*) FROM books WHERE language <> '' AND {visible:id} GROUP BY language"
)

// sql returns the query for the names of the books that the viewer sees.
func (q nameQuery) sql(viewer access.Viewer) string {
	before, rest, _ := strings.Cut(string(q), "{visible:")
	bookID, after, _ := strings.Cut(rest, "}")
	return before + access.Visible(viewer, bookID) + after
}

// listNames returns the names of the viewer's books that begin with prefix, sorted by name. Both
// ignore case. With mostUsed, names with more books come first; then a name
// whose number of books changes between two pages can be missed or listed twice.
//
// It reads all names, a few thousand short rows at most, because SQLite can
// ignore case only for ASCII letters.
func listNames(ctx context.Context, tx db.Queryer, viewer access.Viewer, query nameQuery, prefix string, mostUsed bool, cur string, limit int) (NamePage, error) {
	prefix = fold(strings.TrimSpace(prefix))
	fp := fingerprint(string(query), prefix, strconv.FormatBool(mostUsed))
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
		if mostUsed { // inverted, so that the highest number has the lowest key
			e.pos.key = string(binary.BigEndian.AppendUint64(nil, ^uint64(e.BookCount))) + e.pos.key //nolint:gosec // G115: a count is positive
		}
		if after == nil || e.pos.compare(*after) > 0 {
			list = append(list, e)
		}
		return nil
	}, query.sql(viewer))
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
