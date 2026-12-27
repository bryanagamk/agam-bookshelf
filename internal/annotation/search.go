package annotation

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// The values of the parameter type.
const (
	typeHighlight = "highlight"
	typeNote      = "note" // page notes, and highlights with a note
	typePageNote  = "page_note"
)

const (
	defaultLimit = 24
	maxLimit     = 100
	maxQuery     = 200 // characters
	maxCursor    = 512
	dbTime       = "2006-01-02 15:04:05"
)

// badRequestError is a 400 bad_request with a message for the user.
type badRequestError string

func (e badRequestError) Error() string { return string(e) }

var errCursor = badRequestError("Cursor tidak valid untuk pencarian ini. Muat ulang dari halaman pertama.")

// BookRef is the BookRef schema of the API.
type BookRef struct {
	ID        int64   `json:"id"`
	Title     string  `json:"title"`
	CoverURL  *string `json:"cover_url"`
	PageCount int64   `json:"page_count"`
}

// queryBooks loads books b that the viewer may see; see queryBookmarks for rest.
func queryBooks(ctx context.Context, q db.Queryer, viewer access.Viewer, rest string, args ...any) ([]BookRef, error) {
	return query(ctx, q, func(rows *sql.Rows) (b BookRef, err error) {
		var coverKey string
		err = rows.Scan(&b.ID, &b.Title, &b.PageCount, &coverKey)
		b.CoverURL = catalog.CoverURL(b.ID, coverKey)
		return b, err
	}, "SELECT b.id, b.title, b.page_count, coalesce(b.cover_key, '') FROM books b WHERE "+access.Visible(viewer, "b.id")+" AND "+rest, args)
}

// searchItem is the AnnotationSearchItem schema of the API.
type searchItem struct {
	Type      string     `json:"type"` // typeHighlight or typePageNote
	Book      BookRef    `json:"book"`
	Highlight *Highlight `json:"highlight,omitempty"`
	Note      *Note      `json:"note,omitempty"`
}

type searchPage struct {
	Items      []searchItem `json:"items"`
	NextCursor *string      `json:"next_cursor"`
}

// search selects a page of the annotations of a user. Zero fields do not filter.
type search struct {
	userID      int64
	text        string
	bookID      int64
	color, kind string // kind is the parameter type
	cursor      string
	limit       int
}

// position is where an item stands in the result: first the highest rank, then
// highlights before page notes, then the highest id.
type position struct {
	rank uint64 // Unix time, or the bits of a positive score, which sort like the score
	note bool   // a page note, not a highlight
	id   int64
}

func (p position) compare(o position) int {
	kind := 0
	if p.note != o.note {
		kind = -1
		if p.note {
			kind = 1
		}
	}
	return cmp.Or(cmp.Compare(o.rank, p.rank), kind, cmp.Compare(o.id, p.id))
}

// run returns a page of the result. Run it on one snapshot of the database.
//
// The next page continues after the position of the last item, and a position
// depends on nothing but the item itself. So other annotations, of this or
// another user, never shift the items between pages.
func (s search) run(ctx context.Context, q db.Queryer) (searchPage, error) {
	match := matchQuery(s.text)
	searching := strings.TrimSpace(s.text) != ""
	after, err := decodeCursor(s.cursor, s.fingerprint(searching, match))
	if err != nil {
		return searchPage{}, err
	}
	var found []position
	switch {
	case !searching:
		found, err = s.newest(ctx, q, after)
	case match != "": // otherwise only punctuation, which is never indexed
		found, err = s.relevant(ctx, q, match)
	}
	if err != nil {
		return searchPage{}, err
	}
	slices.SortFunc(found, position.compare)
	if after != nil {
		n, ok := slices.BinarySearchFunc(found, *after, position.compare)
		if ok {
			n++
		}
		found = found[n:]
	}
	page := searchPage{}
	if len(found) > s.limit {
		found = found[:s.limit]
		next := found[s.limit-1].encode(s.fingerprint(searching, match))
		page.NextCursor = &next
	}
	page.Items, err = loadItems(ctx, q, access.Viewer(s.userID), found)
	return page, err
}

// filter is a list of SQL conditions with their arguments.
type filter struct {
	sql  string
	args []any
}

func (f *filter) add(cond string, args ...any) {
	if f.sql != "" {
		f.sql += " AND "
	}
	f.sql += cond
	f.args = append(f.args, args...)
}

// highlights returns the conditions for highlights h.
func (s search) highlights() (f filter) {
	f.add("h.user_id = ? AND "+access.Visible(access.Viewer(s.userID), "h.book_id"), s.userID)
	if s.bookID != 0 {
		f.add("h.book_id = ?", s.bookID)
	}
	if s.color != "" {
		f.add("h.color = ?", s.color)
	}
	if s.kind == typeNote {
		f.add("EXISTS (SELECT 1 FROM notes WHERE highlight_id = h.id)")
	}
	return f
}

// newest returns the first items after the cursor, one more than the limit, of
// each of the two tables.
func (s search) newest(ctx context.Context, q db.Queryer, after *position) ([]position, error) {
	var found []position
	if s.kind != typePageNote {
		f := s.highlights()
		if after != nil {
			id := after.id
			if after.note {
				id = 0 // all highlights of that second came before
			}
			f.add("(h.created_at, h.id) < (?, ?)", after.time(), id)
		}
		list, err := query(ctx, q, func(rows *sql.Rows) (position, error) { return scanTime(rows, false) },
			"SELECT h.id, h.created_at FROM highlights h WHERE "+f.sql+" ORDER BY h.created_at DESC, h.id DESC LIMIT ?", append(f.args, s.limit+1))
		if err != nil {
			return nil, err
		}
		found = list
	}
	if s.kind != typeHighlight && s.color == "" {
		var f filter
		f.add("n.user_id = ? AND n.highlight_id IS NULL AND "+access.Visible(access.Viewer(s.userID), "n.book_id"), s.userID)
		if s.bookID != 0 {
			f.add("n.book_id = ?", s.bookID)
		}
		if after != nil {
			id := after.id
			if !after.note {
				id = math.MaxInt64 // all page notes of that second are still to come
			}
			f.add("(n.created_at, n.id) < (?, ?)", after.time(), id)
		}
		list, err := query(ctx, q, func(rows *sql.Rows) (position, error) { return scanTime(rows, true) },
			"SELECT n.id, n.created_at FROM notes n WHERE "+f.sql+" ORDER BY n.created_at DESC, n.id DESC LIMIT ?", append(f.args, s.limit+1))
		if err != nil {
			return nil, err
		}
		found = append(found, list...)
	}
	return found, nil
}

func scanTime(rows *sql.Rows, note bool) (position, error) {
	p := position{note: note}
	var created time.Time
	err := rows.Scan(&p.id, &created)
	p.rank = uint64(max(created.Unix(), 0))
	return p, err
}

// time returns the creation time of the item as the database stores it.
func (p position) time() string {
	return time.Unix(int64(p.rank), 0).UTC().Format(dbTime) //nolint:gosec // G115: a forged cursor only selects another position
}

// score returns the SQL expression for the BM25 score of a match in the only
// column of an index, with constants for what BM25 takes from the whole index:
// the average length of a text and how rare each word is. That index has the
// texts of all users, so the order of a user's own results would tell which
// words occur in the private annotations of others. highlight() puts 2 bytes
// around every match, which counts them.
func score(index, column string) string {
	const k1, b, averageBytes = 1.2, 0.75, 200
	count := fmt.Sprintf("max(1, (octet_length(highlight(%s, 0, char(1), char(1))) - octet_length(%s)) / 2.0)", index, column)
	// The usual count / (count + x), written so that count is computed only once.
	return fmt.Sprintf("1 / (1 + %g * (%g + %g * octet_length(%s) / %d.0) / %s)", k1, 1-b, b, column, averageBytes, count)
}

var highlightScore, noteScore = score("highlights_fts", "h.quote"), score("notes_fts", "n.body")

// relevant returns all matches. A highlight has the better score of its quote
// and its note.
func (s search) relevant(ctx context.Context, q db.Queryer, match string) ([]position, error) {
	best := map[position]float64{} // without rank
	collect := func(stmt string, args []any) error {
		_, err := query(ctx, q, func(rows *sql.Rows) (_ struct{}, err error) {
			var p position
			var score float64
			err = rows.Scan(&p.note, &p.id, &score)
			best[p] = max(best[p], score)
			return struct{}{}, err
		}, stmt, args)
		return err
	}
	if s.kind != typePageNote {
		f := s.highlights()
		f.add("highlights_fts MATCH ?", match)
		err := collect("SELECT 0, h.id, "+highlightScore+" FROM highlights_fts JOIN highlights h ON h.id = highlights_fts.rowid WHERE "+f.sql, f.args)
		if err != nil {
			return nil, err
		}
	}
	var f filter
	f.add("n.user_id = ? AND "+access.Visible(access.Viewer(s.userID), "n.book_id"), s.userID)
	if s.bookID != 0 {
		f.add("n.book_id = ?", s.bookID)
	}
	if s.color != "" { // never true for page notes
		f.add("h.color = ?", s.color)
	}
	switch s.kind {
	case typeHighlight:
		f.add("n.highlight_id IS NOT NULL")
	case typePageNote:
		f.add("n.highlight_id IS NULL")
	}
	f.add("notes_fts MATCH ?", match)
	err := collect("SELECT n.highlight_id IS NULL, coalesce(n.highlight_id, n.id), "+noteScore+
		" FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid LEFT JOIN highlights h ON h.id = n.highlight_id WHERE "+f.sql, f.args)
	if err != nil {
		return nil, err
	}
	found := make([]position, 0, len(best))
	for p, score := range best {
		p.rank = math.Float64bits(score)
		found = append(found, p)
	}
	return found, nil
}

// loadItems returns the items at these positions, in this order.
func loadItems(ctx context.Context, q db.Queryer, viewer access.Viewer, positions []position) ([]searchItem, error) {
	items := make([]searchItem, len(positions))
	if len(items) == 0 {
		return items, nil
	}
	var highlightIDs, noteIDs, bookIDs []int64
	for _, p := range positions {
		if p.note {
			noteIDs = append(noteIDs, p.id)
		} else {
			highlightIDs = append(highlightIDs, p.id)
		}
	}
	highlights, err := queryHighlights(ctx, q, viewer, "h.id IN (SELECT value FROM json_each(?))", jsonList(highlightIDs))
	if err != nil {
		return nil, err
	}
	notes, err := queryNotes(ctx, q, viewer, "n.id IN (SELECT value FROM json_each(?))", jsonList(noteIDs))
	if err != nil {
		return nil, err
	}
	found := make(map[position]searchItem, len(items))
	for i := range highlights {
		h := &highlights[i]
		bookIDs = append(bookIDs, h.BookID)
		found[position{id: h.ID}] = searchItem{Type: typeHighlight, Book: BookRef{ID: h.BookID}, Highlight: h}
	}
	for i := range notes {
		n := &notes[i]
		bookIDs = append(bookIDs, n.BookID)
		found[position{note: true, id: n.ID}] = searchItem{Type: typePageNote, Book: BookRef{ID: n.BookID}, Note: n}
	}
	list, err := queryBooks(ctx, q, viewer, "b.id IN (SELECT value FROM json_each(?))", jsonList(bookIDs))
	if err != nil {
		return nil, err
	}
	books := make(map[int64]BookRef, len(list))
	for _, b := range list {
		books[b.ID] = b
	}
	for i, p := range positions {
		items[i] = found[position{note: p.note, id: p.id}]
		items[i].Book = books[items[i].Book.ID]
	}
	return items, nil
}

func jsonList(ids []int64) string {
	b, _ := json.Marshal(ids) // cannot fail; nil becomes null, an empty list
	return string(b)
}

// ---- Cursor ----

const fingerprintLen = 8

// fingerprint identifies the query that a cursor belongs to.
func (s search) fingerprint(searching bool, match string) []byte {
	sum := sha256.Sum256(fmt.Appendf(nil, "%d %t %q %d %q %q", s.userID, searching, match, s.bookID, s.color, s.kind))
	return sum[:fingerprintLen]
}

const positionLen = 8 + 1 + 8

func (p position) encode(fingerprint []byte) string {
	b := binary.BigEndian.AppendUint64(slices.Clone(fingerprint), p.rank)
	kind := byte(0)
	if p.note {
		kind = 1
	}
	b = binary.BigEndian.AppendUint64(append(b, kind), uint64(p.id)) //nolint:gosec // G115: a row id
	return base64.RawURLEncoding.EncodeToString(b)
}

// decodeCursor returns nil for the empty string, which is the first page.
func decodeCursor(s string, fingerprint []byte) (*position, error) {
	if s == "" {
		return nil, nil
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(s)
	if err != nil || len(b) != fingerprintLen+positionLen || string(b[:fingerprintLen]) != string(fingerprint) {
		return nil, errCursor
	}
	b = b[fingerprintLen:]
	return &position{rank: binary.BigEndian.Uint64(b), note: b[8] == 1, id: int64(binary.BigEndian.Uint64(b[9:]))}, nil //nolint:gosec // G115: as in position.time
}

// ---- Words ----

// maxTerms is how many words of a search are used, the longest ones.
const maxTerms = 8

// matchQuery turns the text typed by a user into an FTS5 query in which every
// word must occur as the beginning of a word. It returns "" if there is nothing
// to search for. It does the same as matchQuery of package catalog.
func matchQuery(s string) string {
	words := strings.FieldsFunc(strings.ToValidUTF8(s, " "), func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) // FTS5 reads its query up to the first NUL
	})
	var terms []string
	for i, w := range words {
		if hasToken(w) && !implied(w, i, words) {
			terms = append(terms, w)
		}
	}
	if len(terms) > maxTerms {
		slices.SortStableFunc(terms, func(a, b string) int { return utf8.RuneCountInString(b) - utf8.RuneCountInString(a) })
		terms = terms[:maxTerms]
	}
	for i, w := range terms {
		terms[i] = `"` + strings.ReplaceAll(w, `"`, `""`) + `"*`
	}
	return strings.Join(terms, " ")
}

// hasToken reports whether the unicode61 tokenizer finds a word in s.
func hasToken(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool {
		return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.Is(unicode.Co, r)
	})
}

// implied reports whether another word makes words[i] redundant: everything that
// matches "arsitek" also matches "ars". Short words are the expensive ones.
func implied(w string, i int, words []string) bool {
	w = strings.ToLower(w)
	for j, other := range words {
		other = strings.ToLower(other)
		if j != i && strings.HasPrefix(other, w) && (len(other) > len(w) || j < i) {
			return true
		}
	}
	return false
}

// ---- HTTP ----

// parseSearch reads the parameters. The error is a badRequestError or an
// *invalidError.
func parseSearch(r *http.Request) (search, error) {
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return search{}, badRequestError("Parameter URL tidak bisa dibaca.")
	}
	s := search{
		userID: userID(r), text: values.Get("q"), color: values.Get("color"), kind: values.Get("type"),
		cursor: values.Get("cursor"), limit: defaultLimit,
	}
	if len(s.cursor) > maxCursor {
		return search{}, errCursor
	}
	var c checker
	if utf8.RuneCountInString(s.text) > maxQuery {
		c.fail("q", fmt.Sprintf("maksimal %d karakter", maxQuery))
	}
	if s.color != "" {
		c.color(s.color)
	}
	if s.kind != "" && s.kind != typeHighlight && s.kind != typeNote && s.kind != typePageNote {
		c.fail("type", "harus salah satu dari: highlight, note, page_note")
	}
	number := func(name string, maximum int64, set func(int64)) {
		text := values.Get(name)
		if text == "" {
			return
		}
		n, parseErr := strconv.ParseInt(text, 10, 64)
		switch {
		case errors.Is(parseErr, strconv.ErrSyntax):
			err = badRequestError("Parameter " + name + " harus berupa angka.")
		case (parseErr != nil || n < 1 || n > maximum) && maximum == math.MaxInt64:
			c.fail(name, "harus minimal 1")
		case parseErr != nil || n < 1 || n > maximum:
			c.fail(name, fmt.Sprintf("harus antara 1 dan %d", maximum))
		default:
			set(n)
		}
	}
	number("book", math.MaxInt64, func(n int64) { s.bookID = n })
	number("limit", maxLimit, func(n int64) { s.limit = int(n) })
	if err == nil {
		err = c.err()
	}
	return s, err
}

func (h handlers) search(w http.ResponseWriter, r *http.Request) {
	s, err := parseSearch(r)
	var page searchPage
	if err == nil {
		err = h.view(r.Context(), func(q db.Queryer) error {
			page, err = s.run(r.Context(), q)
			return err
		})
	}
	h.respond(w, r, http.StatusOK, page, err)
}
