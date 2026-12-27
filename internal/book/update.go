package book

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

// Limits of BookUpdate in api/components/schemas/books.yaml.
const (
	maxTitle       = 500
	maxDescription = 10_000
	maxName        = 200 // author, series, publisher
	maxTag         = 50
	maxAuthors     = 20
	maxTags        = 30
	maxYear        = 2100

	// maxUpdateBytes has room for all fields at their limits, even if every
	// character is written as an escape sequence.
	maxUpdateBytes = 512 << 10
)

var (
	isbnPattern     = regexp.MustCompile(`^$|^[0-9]{9}[0-9Xx]$|^[0-9]{13}$`)
	languagePattern = regexp.MustCompile(`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$`)
)

// nullable is an optional field that may be null.
type nullable[T any] struct {
	set   bool
	value *T
}

func (n *nullable[T]) UnmarshalJSON(b []byte) error {
	n.set = true
	return json.Unmarshal(b, &n.value)
}

// update is the schema BookUpdate of the API contract. What is not set stays as
// it is.
type update struct {
	Title         *string           `json:"title"`
	Description   *string           `json:"description"`
	Authors       *[]string         `json:"authors"`
	Tags          *[]string         `json:"tags"`
	Series        nullable[string]  `json:"series"`
	SeriesIndex   nullable[float64] `json:"series_index"`
	ISBN          *string           `json:"isbn"`
	Publisher     *string           `json:"publisher"`
	PublishedYear nullable[int64]   `json:"published_year"`
	Language      *string           `json:"language"`

	DownloadAllowed *bool `json:"download_allowed"`
	IsPrivate       *bool `json:"is_private"`
}

func (u *update) empty() bool {
	return u.Title == nil && u.Description == nil && u.Authors == nil && u.Tags == nil && !u.Series.set && !u.SeriesIndex.set &&
		u.ISBN == nil && u.Publisher == nil && !u.PublishedYear.set && u.Language == nil && u.DownloadAllowed == nil && u.IsPrivate == nil
}

// clean normalizes the values and returns what is wrong with them.
func (u *update) clean() invalidFields {
	invalid := invalidFields{}
	line := func(field string, s *string, minimum, maximum int) {
		if s == nil {
			return
		}
		if problem := textline.Clean(s, minimum, maximum); problem != "" {
			invalid[field] = problem
		}
	}
	list := func(field string, names *[]string, maxItems, maxRunes int) {
		if names == nil {
			return
		}
		if len(*names) > maxItems {
			invalid[field] = fmt.Sprintf("maksimal %d", maxItems)
			return
		}
		unique := []string{}
		for _, name := range *names {
			if problem := textline.Clean(&name, 1, maxRunes); problem != "" {
				invalid[field] = "setiap isian " + problem
				return
			}
			if !slices.Contains(unique, name) {
				unique = append(unique, name)
			}
		}
		*names = unique
	}
	line("title", u.Title, 1, maxTitle)
	list("authors", u.Authors, maxAuthors, maxName)
	list("tags", u.Tags, maxTags, maxTag)
	line("series", u.Series.value, 0, maxName)
	line("publisher", u.Publisher, 0, maxName)
	if s := u.Description; s != nil {
		*s = strings.TrimSpace(*s)
		if utf8.RuneCountInString(*s) > maxDescription {
			invalid["description"] = fmt.Sprintf("maksimal %d karakter", maxDescription)
		} else if strings.ContainsRune(*s, 0) {
			invalid["description"] = "berisi karakter yang tidak didukung"
		}
	}
	if s := u.ISBN; s != nil && !isbnPattern.MatchString(*s) {
		invalid["isbn"] = "harus 10 atau 13 digit tanpa tanda hubung"
	}
	if s := u.Language; s != nil && !languagePattern.MatchString(*s) {
		invalid["language"] = "harus berupa kode bahasa, mis. id atau en"
	}
	if n := u.PublishedYear.value; n != nil && (*n < 0 || *n > maxYear) {
		invalid["published_year"] = fmt.Sprintf("harus antara 0 dan %d", maxYear)
	}
	if n := u.SeriesIndex.value; n != nil && *n < 0 {
		invalid["series_index"] = "tidak boleh negatif"
	}
	return invalid
}

func (h *handlers) update(w http.ResponseWriter, r *http.Request) {
	if _, ok := bookID(w, r); !ok {
		return
	}
	var u update
	if !httpx.DecodeJSON(w, r, maxUpdateBytes, &u) {
		return
	}
	if u.empty() {
		httpx.WriteErrorDetails(w, http.StatusUnprocessableEntity, "validation_failed", "Tidak ada field yang diubah.",
			map[string]any{"fields": map[string]string{}})
		return
	}
	if user, _ := auth.CurrentUser(r.Context()); u.DownloadAllowed != nil && !user.IsAdmin() {
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Hanya admin yang bisa mengatur izin unduhan.")
		return
	}
	var b Detail
	h.answer(w, r, &b, func(ctx context.Context, userID, id int64) error {
		if invalid := u.clean(); len(invalid) > 0 {
			return invalid
		}
		var old Detail
		err := h.DB.Write(ctx, func(tx *sql.Tx) (err error) {
			if old, err = Get(ctx, tx, userID, id); err != nil {
				return err
			}
			err = db.BooksFTS.Update(ctx, tx, id, func() error { return u.apply(ctx, tx, id) })
			if err == nil {
				b, err = Get(ctx, tx, userID, id)
			}
			return err
		})
		if err != nil {
			return err
		}
		if fields := changedFields(old, b); len(fields) > 0 {
			audit.Log(ctx, h.Logger, "update_book", "book_id", id, "fields", fields)
		}
		return nil
	})
}

// changedFields returns the names of the fields of update that differ. Clients may
// send unchanged ones too, and removing a series also removes its index.
func changedFields(old, updated Detail) (fields []string) {
	for _, f := range []struct {
		name     string
		old, new any
	}{
		{"title", old.Title, updated.Title},
		{"description", old.Description, updated.Description},
		{"authors", old.Authors, updated.Authors},
		{"tags", old.Tags, updated.Tags},
		{"series", old.Series, updated.Series},
		{"series_index", old.SeriesIndex, updated.SeriesIndex},
		{"isbn", old.ISBN, updated.ISBN},
		{"publisher", old.Publisher, updated.Publisher},
		{"published_year", old.PublishedYear, updated.PublishedYear},
		{"language", old.Language, updated.Language},
		{"download_allowed", old.DownloadAllowed, updated.DownloadAllowed},
		{"is_private", old.IsPrivate, updated.IsPrivate},
	} {
		if !reflect.DeepEqual(f.old, f.new) {
			fields = append(fields, f.name)
		}
	}
	return fields
}

// touched is the SQL for a new updated_at, given the current time. It always
// differs from the old one, which has a precision of a second: catalog cursors
// recognize an edited book by it.
const touched = "updated_at = max(?, datetime(updated_at, '+1 second'))"

// apply writes u, which must be clean. Run it inside db.BooksFTS.Update.
func (u *update) apply(ctx context.Context, tx *sql.Tx, id int64) error {
	set, args := []string{touched}, []any{time.Now()}
	add := func(column string, value any) {
		set = append(set, column+" = ?")
		args = append(args, value)
	}
	for column, value := range map[string]*string{"title": u.Title, "description": u.Description, "isbn": u.ISBN, "publisher": u.Publisher, "language": u.Language} {
		if value != nil {
			add(column, *value)
		}
	}
	if u.DownloadAllowed != nil {
		add("download_allowed", *u.DownloadAllowed)
	}
	if u.IsPrivate != nil {
		add("is_private", *u.IsPrivate)
	}
	if u.PublishedYear.set {
		add("published_year", u.PublishedYear.value)
	}

	var series string
	if u.Series.set {
		if u.Series.value != nil {
			series = *u.Series.value
		}
		add("series", series)
	} else if err := tx.QueryRowContext(ctx, "SELECT coalesce(series, '') FROM books WHERE id = ?", id).Scan(&series); err != nil {
		return err
	}
	switch {
	case series == "" && u.Series.set:
		add("series_index", nil)
	case series == "" && u.SeriesIndex.value != nil:
		return invalidFields{"series_index": "hanya untuk buku yang punya seri"}
	case u.SeriesIndex.set:
		add("series_index", u.SeriesIndex.value)
	}

	for _, names := range []struct {
		list  *[]string
		table nameTable
	}{{u.Authors, authors}, {u.Tags, tags}} {
		if names.list == nil {
			continue
		}
		if err := names.table.replace(ctx, tx, id, *names.list); err != nil {
			return err
		}
		add(names.table.textColumn, strings.Join(*names.list, ", "))
	}
	_, err := tx.ExecContext(ctx, "UPDATE books SET "+strings.Join(set, ", ")+" WHERE id = ?", append(args, id)...) //nolint:gosec // G202: only the constant column names above
	return err
}

// nameTable is a table of names and the table that links it to books.
type nameTable struct{ names, links, column, textColumn string }

var (
	authors = nameTable{"authors", "book_authors", "author_id", "authors_text"}
	tags    = nameTable{"tags", "book_tags", "tag_id", "tags_text"}
)

func (t nameTable) sql(query string) string {
	return strings.NewReplacer("{names}", t.names, "{links}", t.links, "{column}", t.column).Replace(query)
}

// replace links the book to exactly these names. All links are deleted first,
// because their order of insertion is the order in which names are shown.
func (t nameTable) replace(ctx context.Context, tx *sql.Tx, id int64, list []string) error {
	old, err := t.linked(ctx, tx, id)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, t.sql("DELETE FROM {links} WHERE book_id = ?"), id); err != nil {
		return err
	}
	for _, name := range list {
		if _, err := tx.ExecContext(ctx, t.sql("INSERT INTO {names} (name) VALUES (?) ON CONFLICT DO NOTHING"), name); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, t.sql("INSERT INTO {links} (book_id, {column}) SELECT ?, id FROM {names} WHERE name = ?"), id, name); err != nil {
			return err
		}
	}
	return t.deleteUnused(ctx, tx, old)
}

// linked returns the ids of the names of a book.
func (t nameTable) linked(ctx context.Context, tx *sql.Tx, id int64) (ids []int64, err error) {
	rows, err := tx.QueryContext(ctx, t.sql("SELECT {column} FROM {links} WHERE book_id = ?"), id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var n int64
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		ids = append(ids, n)
	}
	return ids, rows.Err()
}

// deleteUnused deletes those of the names that no book has any more.
func (t nameTable) deleteUnused(ctx context.Context, tx *sql.Tx, ids []int64) error {
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, t.sql("DELETE FROM {names} WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM {links} WHERE {column} = ?1)"), id); err != nil {
			return err
		}
	}
	return nil
}
