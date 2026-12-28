package catalog

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Sort is an order of the catalog.
type Sort string

// The sort orders of the API contract.
const (
	SortRelevance Sort = "relevance"
	SortNewest    Sort = "newest"
	SortTitle     Sort = "title"
	SortLastRead  Sort = "last_read"
	SortSeries    Sort = "series"
)

func (s Sort) valid() bool {
	return s == SortRelevance || s == SortNewest || s == SortTitle || s == SortLastRead || s == SortSeries
}

// Query selects a page of books. Empty fields do not filter.
type Query struct {
	Viewer  access.Viewer // who sees the result; other people's private books are left out
	UserID  int64         // whose progress is shown and sorted by
	ShelfID int64         // only books on this shelf; the caller checks access to it
	Opened  bool          // only books of which the user has progress
	// UploadedBy is 0, or the user whose uploads alone are listed. Never take it from the
	// request: only the uploader may ask for this list.
	UploadedBy int64

	Text string // words to search for
	// Exact names, of which a book needs one per filter. Empty ones are ignored.
	Languages, Tags, Authors, Publishers []string
	Series                               string // exact name
	MinRating                            int64  // lowest average rating, 0 for all books
	DownloadAllowed                      *bool  // only books that readers may, or may not, download
	Sort                                 Sort   // default: SortRelevance with Text, else SortNewest
	Cursor                               string // Page.NextCursor of the previous page
	Limit                                int    // at least 1
}

// fingerprint is the same for queries that differ only in the order or the
// repetition of the values of a filter.
func (q Query) fingerprint(order Sort, searching bool, match string) string {
	parts := []string{"books", string(order), strconv.FormatBool(searching), match, q.Series, strconv.FormatInt(q.ShelfID, 10),
		strconv.FormatInt(q.MinRating, 10)}
	for _, values := range [][]string{q.Languages, q.Tags, q.Authors, q.Publishers} {
		values = distinct(values)
		// The number keeps the values of one filter apart from those of the next.
		parts = append(append(parts, strconv.Itoa(len(values))), values...)
	}
	if q.DownloadAllowed != nil {
		parts = append(parts, strconv.FormatBool(*q.DownloadAllowed))
	}
	if q.Opened {
		parts = append(parts, "opened", strconv.FormatInt(q.UserID, 10))
	}
	if q.UploadedBy != 0 {
		parts = append(parts, "uploaded", strconv.FormatInt(q.UploadedBy, 10))
	}
	return fingerprint(parts...)
}

// distinct returns the values that are not empty, sorted and without duplicates.
func distinct(values []string) []string {
	values = slices.DeleteFunc(slices.Clone(values), func(s string) bool { return s == "" })
	slices.Sort(values)
	return slices.Compact(values)
}

// Page is a page of books.
type Page struct {
	Items      []Book  `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// SQL expressions of the sort keys.
const (
	createdKey = "b.created_at"
	titleKey   = "substr(b.title, 1, 80)" // keyRunes; indexed by 0100_catalog_indexes.sql
)

// matches is a query for the books that match an FTS5 query, with the sort keys of
// byRelevance: rank, lowest first, and words, the length of the title.
//
// The value of bm25() must not decide the order: it depends on how rare a word is in
// the whole index, which has the private books of others, so that the order of a
// user's own books would tell which words are in there. Only two things are taken
// from it that depend on nothing but the book. With a weight like 1e30 for a column,
// each word that is in the column counts fully and always the same, and a word that
// is not there counts nothing. The sum is therefore 0 if none of the words is in the
// column, and the same as for all columns together if all of them are.
//
// This is much faster than highlight(), which reads the text of every match. The
// table _docsize has the number of words of each column. One byte is enough for
// titles below 128 words, and others come after those. LIMIT -1 stops SQLite from
// merging the subquery into the outer one, which would compute each sum several times.
//
// The tolerance of 1e-9 is for rounding: equal sums can differ in their last digits.
// It must stay below the share that one missing word can have. FTS5 gives a word that is
// in most books a weight of only 1e-6, and a rare one ln(number of books), below 14 for a
// million. With at most maxTerms = 8 words that share is at least 1e-6 / (7 * 14), about
// 1e-8. Check the tolerance again before raising maxTerms.
const matches = `SELECT id, CASE WHEN title <= every * (1 - 1e-9) THEN -10 WHEN title < 0 THEN -5 ELSE 0 END
		+ CASE WHEN names <= every * (1 - 1e-9) THEN -5 WHEN names < 0 THEN -3 ELSE 0 END AS rank,
		(SELECT substr(sz, 1, 1) FROM books_fts_docsize WHERE id = m.id) AS words
	FROM (SELECT rowid AS id,
			bm25(books_fts, 1e30, 1e30, 1e30, 1e30, 1e30) AS every,
			bm25(books_fts, 1e30, 0, 0, 0, 0) AS title,
			bm25(books_fts, 0, 0, 1e30, 1e30, 1e30) AS names -- authors, tags, series
		FROM books_fts WHERE books_fts MATCH ? LIMIT -1) m`

const dbTime = "2006-01-02 15:04:05"

// List returns the books that match q. Run it in db.View, so that its queries
// see the same data. An unusable cursor is ErrCursor.
//
// Paging continues after the position of the last book, not after a number of
// books. Books that are added or deleted meanwhile do not shift the others, and
// only a book whose own sort key changes can be missed or listed twice. For the
// one exception by relevance, see byRelevance.
func List(ctx context.Context, tx db.Queryer, q Query) (Page, error) {
	match := matchQuery(q.Text)
	searching := strings.TrimSpace(q.Text) != ""
	order := q.Sort
	if order == "" {
		order = SortRelevance
	}
	if order == SortRelevance && !searching {
		order = SortNewest
	}
	fp := q.fingerprint(order, searching, match)
	after, err := decodeCursor(q.Cursor, fp)
	if err != nil {
		return Page{}, err
	}
	page := Page{Items: []Book{}}
	if searching && match == "" {
		return page, nil // only punctuation, which is never indexed
	}

	var f filter
	if order != SortRelevance { // byRelevance has it already
		f.add(access.Visible(q.Viewer, "b.id"))
	}
	if q.MinRating != 0 { // rounded as it is shown
		f.add("b.id IN (SELECT book_id FROM reviews GROUP BY book_id HAVING round(avg(rating), 1) >= ?)", q.MinRating)
	}
	f.addAny("b.language IN (?)", q.Languages)
	f.addAny("b.id IN (SELECT bt.book_id FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE t.name IN (?))", q.Tags)
	f.addAny("b.id IN (SELECT ba.book_id FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE a.name IN (?))", q.Authors)
	f.addAny("b.publisher IN (?)", q.Publishers)
	if q.Series != "" {
		f.add("b.series = ?", q.Series)
	}
	if q.DownloadAllowed != nil {
		f.add("b.download_allowed = ?", *q.DownloadAllowed)
	}
	if q.ShelfID != 0 {
		f.add("b.id IN (SELECT book_id FROM shelf_books WHERE shelf_id = ?)", q.ShelfID)
	}
	if q.UploadedBy != 0 {
		f.add("b.uploaded_by = ?", q.UploadedBy)
	}
	if q.Opened {
		f.add("EXISTS (SELECT 1 FROM reading_progress o WHERE o.user_id = ? AND o.book_id = b.id)", q.UserID)
	}
	if match != "" && order != SortRelevance {
		f.add("b.id IN (SELECT rowid FROM books_fts WHERE books_fts MATCH ?)", match)
	}

	// One more than needed tells whether there is a next page.
	var rows []cursor
	switch order {
	case SortRelevance:
		rows, err = byRelevance(ctx, tx, f, q.Viewer, match, after, q.Limit+1)
	case SortTitle:
		rows, err = byTitle(ctx, tx, f, after, q.Limit+1)
	case SortLastRead:
		rows, err = byLastRead(ctx, tx, f, q.UserID, after, q.Limit+1)
	case SortSeries:
		rows, err = bySeries(ctx, tx, f, after, q.Limit+1)
	case SortNewest:
		rows, err = byNewest(ctx, tx, f, after, q.Limit+1)
	default:
		err = fmt.Errorf("unknown sort %q", order)
	}
	if err != nil {
		return Page{}, err
	}
	if len(rows) > q.Limit {
		rows = rows[:q.Limit]
		next := rows[q.Limit-1].encode(fp)
		page.NextCursor = &next
	}
	ids := make([]int64, len(rows))
	for i, r := range rows {
		ids[i] = int64(r.id) //nolint:gosec // G115: a row id read by scanPositions
	}
	page.Items, err = Books(ctx, tx, q.Viewer, q.UserID, ids)
	return page, err
}

// filter is a list of SQL conditions on books b, joined with AND.
type filter struct {
	conds []string
	args  []any
}

func (f *filter) add(cond string, args ...any) {
	f.conds = append(f.conds, cond)
	f.args = append(f.args, args...)
}

// addAny adds a condition in which "?" stands for the list of values, unless
// there are none.
func (f *filter) addAny(cond string, values []string) {
	values = distinct(values)
	if len(values) == 0 {
		return
	}
	args := make([]any, len(values))
	for i, v := range values {
		args[i] = v
	}
	f.add(strings.Replace(cond, "?", strings.Repeat("?, ", len(values)-1)+"?", 1), args...)
}

// with returns a copy with one more condition.
func (f filter) with(cond string, args ...any) filter {
	return filter{append(slices.Clone(f.conds), cond), append(slices.Clone(f.args), args...)}
}

func (f filter) where() string {
	if len(f.conds) == 0 {
		return ""
	}
	return " WHERE " + strings.Join(f.conds, " AND ")
}

// validTime reports whether a cursor key is a time as stored in the database.
func validTime(s string) bool {
	_, err := time.Parse(dbTime, s)
	return err == nil
}

func byNewest(ctx context.Context, tx db.Queryer, f filter, after *cursor, limit int) ([]cursor, error) {
	if after != nil {
		if !validTime(after.key) {
			return nil, ErrCursor
		}
		f = f.with("("+createdKey+", b.id) < (?, ?)", after.key, int64(after.id)) //nolint:gosec // G115: a forged id only selects another position
	}
	return positions(ctx, tx, "SELECT CAST("+createdKey+" AS TEXT), b.id FROM books b"+f.where()+
		" ORDER BY "+createdKey+" DESC, b.id DESC LIMIT ?", append(f.args, limit)...)
}

func byTitle(ctx context.Context, tx db.Queryer, f filter, after *cursor, limit int) ([]cursor, error) {
	if after != nil {
		f = f.with("("+titleKey+" COLLATE NOCASE, b.id) > (?, ?)", after.key, int64(after.id)) //nolint:gosec // G115: as in byNewest
	}
	return positions(ctx, tx, "SELECT "+titleKey+", b.id FROM books b"+f.where()+
		" ORDER BY "+titleKey+" COLLATE NOCASE, b.id LIMIT ?", append(f.args, limit)...)
}

// neverRead starts the cursor key of a book that the user never opened. It is
// followed by the key of byNewest. The key of a book that was opened is the time
// it was last read.
const neverRead = "-"

// byLastRead lists the books that the user has read, latest first, and then
// all others, newest first.
func byLastRead(ctx context.Context, tx db.Queryer, f filter, userID int64, after *cursor, limit int) ([]cursor, error) {
	var rows []cursor
	if after == nil || !strings.HasPrefix(after.key, neverRead) {
		read := f.with("p.user_id = ? AND p.updated_at IS NOT NULL", userID)
		if after != nil {
			if !validTime(after.key) {
				return nil, ErrCursor
			}
			read = read.with("(p.updated_at, b.id) < (?, ?)", after.key, int64(after.id)) //nolint:gosec // G115: as in byNewest
		}
		var err error
		rows, err = positions(ctx, tx, "SELECT CAST(p.updated_at AS TEXT), b.id FROM reading_progress p CROSS JOIN books b ON b.id = p.book_id"+
			read.where()+" ORDER BY p.updated_at DESC, b.id DESC LIMIT ?", append(read.args, limit)...)
		if err != nil || len(rows) == limit {
			return rows, err
		}
		after = nil
	} else {
		after = &cursor{strings.TrimPrefix(after.key, neverRead), after.id}
	}
	unread := f.with("NOT EXISTS (SELECT 1 FROM reading_progress p WHERE p.user_id = ? AND p.book_id = b.id AND p.updated_at IS NOT NULL)", userID)
	rest, err := byNewest(ctx, tx, unread, after, limit-len(rows))
	for _, r := range rest {
		rows = append(rows, cursor{neverRead + r.key, r.id})
	}
	return rows, err
}

// bySeries has its own limits, in bytes, because a cursor holds both. A series in
// ASCII always fits (it has at most 200 characters), so that only very long names
// in other scripts can be taken for the same series.
const (
	seriesKeyBytes      = 200
	seriesTitleKeyBytes = 150
)

// SQL expressions of the sort keys of bySeries, in order. NOCASE ignores the case
// of ASCII letters, as for titles.
var seriesKeys = []string{
	fmt.Sprintf("CAST(substr(CAST(b.series AS BLOB), 1, %d) AS TEXT) COLLATE NOCASE", seriesKeyBytes),
	"b.series_index IS NULL", // books without a number come last
	"ifnull(b.series_index, 0.0)",
	fmt.Sprintf("CAST(substr(CAST(b.title AS BLOB), 1, %d) AS TEXT) COLLATE NOCASE", seriesTitleKeyBytes),
	"b.id",
}

// seriesPosition is the cursor key of a book in a series.
type seriesPosition struct {
	series     string
	unnumbered bool
	number     float64
	title      string
}

// noSeries starts the cursor key of a book without a series. It is followed by
// the key of byTitle. The key of a book in a series starts with inSeries.
const inSeries, noSeries = "+", "-"

func (p seriesPosition) encode() string {
	b := []byte(inSeries)
	if p.unnumbered {
		b = append(b, 1)
	} else {
		b = append(b, 0)
	}
	b = binary.BigEndian.AppendUint64(b, math.Float64bits(p.number))
	b = binary.AppendUvarint(b, uint64(len(p.series)))
	return string(append(append(b, p.series...), p.title...))
}

func decodeSeriesPosition(key string) (p seriesPosition, err error) {
	rest, ok := strings.CutPrefix(key, inSeries)
	if !ok || len(rest) < 9 || rest[0] > 1 {
		return p, ErrCursor
	}
	p.unnumbered = rest[0] == 1
	p.number = math.Float64frombits(binary.BigEndian.Uint64([]byte(rest[1:9])))
	names := rest[9:]
	size, n := binary.Uvarint([]byte(names))
	if n <= 0 || size > uint64(len(names)-n) || math.IsNaN(p.number) { //nolint:gosec // G115: n is at most the length
		return p, ErrCursor
	}
	names = names[n:]
	p.series, p.title = names[:size], names[size:]
	return p, nil
}

// bySeries lists the books of each series by number, then all books without a
// series by title.
func bySeries(ctx context.Context, tx db.Queryer, f filter, after *cursor, limit int) ([]cursor, error) {
	var list []cursor
	if after == nil || !strings.HasPrefix(after.key, noSeries) {
		in := f.with("b.series <> ''")
		if after != nil {
			p, err := decodeSeriesPosition(after.key)
			if err != nil {
				return nil, err
			}
			in = in.with("("+strings.Join(seriesKeys, ", ")+") > (?, ?, ?, ?, ?)",
				p.series, p.unnumbered, p.number, p.title, int64(after.id)) //nolint:gosec // G115: as in byNewest
		}
		keys := strings.Join(seriesKeys, ", ")
		err := each(ctx, tx, func(rows *sql.Rows) error {
			var p seriesPosition
			var id int64
			err := rows.Scan(&p.series, &p.unnumbered, &p.number, &p.title, &id)
			list = append(list, cursor{p.encode(), uint64(id)}) //nolint:gosec // G115: converted back unchanged
			return err
		}, "SELECT "+keys+" FROM books b"+in.where()+" ORDER BY "+keys+" LIMIT ?", append(in.args, limit)...)
		if err != nil || len(list) == limit {
			return list, err
		}
		after = nil
	} else {
		after = &cursor{strings.TrimPrefix(after.key, noSeries), after.id}
	}
	rest, err := byTitle(ctx, tx, f.with("ifnull(b.series, '') = ''"), after, limit-len(list))
	for _, r := range rest {
		list = append(list, cursor{noSeries + r.key, r.id})
	}
	return list, err
}

// maxAnchors is how many of the last books a relevance cursor remembers.
const maxAnchors = 5

// relevanceKey is the cursor key of byRelevance, as JSON.
type relevanceKey struct {
	Listed  int      `json:"n"` // number of books up to and including the last one
	Anchors []anchor `json:"a"` // the last books, latest first
}

// anchor is a book as it was when its page was made.
type anchor struct {
	ID      int64  `json:"i"`
	Updated string `json:"u"`
}

// byRelevance lists the matches of an FTS5 query, best first: books with all words in
// the title, then with some of them there, and likewise for authors, tags and series
// together. A match in the description alone comes last. Of equals, the shorter title
// is the closer match, then the newer book.
//
// Other books have no influence on where a book stands; see matches. But an edit can
// move a book. The cursor therefore names the last books instead of a position, and
// the next page continues after the latest one that still matches and was not edited.
// If there is none, it continues after as many books as were listed so far.
//
// The query ranks the books in a subquery that reads nothing but the index, and looks
// at books only for the filters and the final rows: a short prefix matches almost
// every book, and this is what keeps it fast.
func byRelevance(ctx context.Context, tx db.Queryer, f filter, viewer access.Viewer, match string, after *cursor, limit int) ([]cursor, error) {
	var last relevanceKey
	var h filter
	offset := 0
	h.add(access.Visible(viewer, "id"))
	if len(f.conds) > 0 {
		h.add("id IN (SELECT b.id FROM books b"+f.where()+")", f.args...)
	}
	if after != nil {
		if err := json.Unmarshal([]byte(after.key), &last); err != nil || len(last.Anchors) > maxAnchors || last.Listed < 0 {
			return nil, ErrCursor
		}
		offset = last.Listed
		for _, a := range last.Anchors {
			var rank int64
			var words []byte
			err := tx.QueryRowContext(ctx, "SELECT rank, words FROM ("+matches+") WHERE id = (SELECT id FROM books WHERE id = ? AND updated_at = ? AND "+access.Visible(viewer, "id")+")",
				match, a.ID, a.Updated).Scan(&rank, &words)
			if err == nil {
				h.add("(rank, words, -id) > (?, ?, ?)", rank, words, -a.ID)
				offset = 0
				break
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return nil, err
			}
		}
	}
	var list []cursor
	err := each(ctx, tx, func(rows *sql.Rows) error {
		var a anchor
		if err := rows.Scan(&a.ID, &a.Updated); err != nil {
			return err
		}
		last.Listed++
		last.Anchors = append([]anchor{a}, last.Anchors[:min(len(last.Anchors), maxAnchors-1)]...)
		key, err := json.Marshal(last)
		list = append(list, cursor{string(key), uint64(a.ID)}) //nolint:gosec // G115: converted back unchanged
		return err
	}, `SELECT h.id, CAST(b.updated_at AS TEXT) FROM (
			SELECT id, rank, words FROM (`+matches+`)`+h.where()+`
			ORDER BY rank, words, id DESC LIMIT ? OFFSET ?
		) h JOIN books b ON b.id = h.id ORDER BY h.rank, h.words, h.id DESC`, append(append([]any{match}, h.args...), limit, offset)...)
	return list, err
}

// positions runs a query for sort keys and book ids.
func positions(ctx context.Context, tx db.Queryer, query string, args ...any) (list []cursor, err error) {
	err = each(ctx, tx, func(rows *sql.Rows) error {
		var key string
		var id int64
		if err := rows.Scan(&key, &id); err != nil {
			return err
		}
		list = append(list, cursor{key, uint64(id)}) //nolint:gosec // G115: converted back unchanged
		return nil
	}, query, args...)
	return list, err
}

// each calls fn for every row of a query.
func each(ctx context.Context, tx db.Queryer, fn func(*sql.Rows) error, query string, args ...any) error {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := fn(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}
