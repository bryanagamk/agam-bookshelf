// Package catalog serves the read side of the book collection: the catalog with
// search, filters and sorting, "continue reading", series to go on with, and the lists of authors,
// tags, series, publishers and languages.
//
// Other packages build on it: Books returns the book cards of the API, and
// ServeBooks answers any request with the parameters of listBooks, optionally
// for one shelf. ServeUserBooks shows admins the books of another user.
package catalog

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// Register adds the catalog routes, for all logged-in users, and what a user has
// read, for admins.
func Register(r chi.Router, d *app.Deps) {
	r.With(auth.RequireRole(auth.RoleAdmin)).Get("/users/{userId}/reading", userReading(d))
	r = r.With(auth.RequireRole(auth.RoleReader))
	r.Get("/books", func(w http.ResponseWriter, r *http.Request) { _ = ServeBooks(w, r, d, 0, nil) })
	r.Get("/books/continue-reading", continueReading(d))
	r.Get("/authors", names(d, authorNames))
	r.Get("/tags", names(d, tagNames))
	r.Get("/series", names(d, seriesNames))
	r.Get("/series/continue", continueSeries(d))
	r.Get("/publishers", names(d, publisherNames))
	r.Get("/languages", names(d, languageNames))
}

const defaultLimit, maxLimit = 24, 100

// maxValues is how many values one filter may have.
const maxValues = 20

// ServeBooks answers a request with the parameters of listBooks. A shelfID other
// than 0 restricts it to that shelf. Then check must refuse users who may not see
// the shelf. It runs on the snapshot that the books are read from: checked any
// earlier, the shelf could be private by now. An error of check is returned, and
// the response is then up to the caller. In all other cases the result is nil.
func ServeBooks(w http.ResponseWriter, r *http.Request, d *app.Deps, shelfID int64, check func(ctx context.Context, tx *sql.Tx) error) error {
	if shelfID != 0 && check == nil {
		panic("catalog: ServeBooks for a shelf without a check")
	}
	p := parseParams(r)
	q := Query{
		ShelfID:    shelfID,
		Text:       p.text("q", 200),
		MinRating:  p.rating("min_rating"),
		Languages:  p.texts("language", 200),
		Tags:       p.texts("tag", 50),
		Authors:    p.texts("author", 200),
		Publishers: p.texts("publisher", 200),
		Series:     p.text("series", 200),
		Sort:       Sort(p.values.Get("sort")),
		Cursor:     p.values.Get("cursor"),
		Limit:      p.limit(defaultLimit, maxLimit),
	}
	if q.Sort != "" && !q.Sort.valid() {
		p.invalid("sort", "harus relevance, newest, title, last_read, atau series")
	}
	var mine *bool
	if shelfID == 0 { // listShelfBooks does not have these
		q.DownloadAllowed = p.boolean("download_allowed")
		mine = p.boolean("uploaded_by_me")
	}
	var refused error
	respond(w, r, d, p, func(ctx context.Context, tx *sql.Tx, userID int64) (any, error) {
		if check != nil {
			if refused = check(ctx, tx); refused != nil {
				return nil, errRefused
			}
		}
		q.Viewer, q.UserID = access.Viewer(userID), userID
		if mine != nil && *mine {
			q.UploadedBy = userID
		}
		return List(ctx, tx, q)
	})
	return refused
}

// errRefused makes respond leave the response to the caller of ServeBooks.
var errRefused = errors.New("refused by the check")

func continueReading(d *app.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := parseParams(r)
		limit := p.limit(12, 24)
		respond(w, r, d, p, func(ctx context.Context, tx *sql.Tx, userID int64) (any, error) {
			books, err := ContinueReading(ctx, tx, userID, limit)
			return map[string]any{"items": books}, err
		})
	}
}

func continueSeries(d *app.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := parseParams(r)
		limit := p.limit(12, 24)
		respond(w, r, d, p, func(ctx context.Context, tx *sql.Tx, userID int64) (any, error) {
			series, err := ContinueSeries(ctx, tx, userID, limit)
			return map[string]any{"items": series}, err
		})
	}
}

func names(d *app.Deps, query nameQuery) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := parseParams(r)
		prefix := p.text("q", 100)
		limit := p.limit(defaultLimit, maxLimit)
		sort := p.values.Get("sort")
		if sort != "" && sort != "name" && sort != "book_count" {
			p.invalid("sort", "harus name atau book_count")
		}
		respond(w, r, d, p, func(ctx context.Context, tx *sql.Tx, userID int64) (any, error) {
			page, err := listNames(ctx, tx, access.Viewer(userID), query, prefix, sort == "book_count", p.values.Get("cursor"), limit)
			if err != nil || query != seriesNames {
				return page, err
			}
			return describeSeries(ctx, tx, userID, page)
		})
	}
}

// respond runs fn on one snapshot of the database and writes its result, unless
// the parameters are invalid.
func respond(w http.ResponseWriter, r *http.Request, d *app.Deps, p *params, fn func(ctx context.Context, tx *sql.Tx, userID int64) (any, error)) {
	user, ok := auth.CurrentUser(r.Context())
	switch {
	case !ok:
		httpx.WriteError(w, http.StatusUnauthorized, "unauthorized", "Silakan login terlebih dahulu.")
		return
	case p.malformed != "":
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", p.malformed)
		return
	case len(p.fields) > 0:
		httpx.WriteErrorDetails(w, http.StatusUnprocessableEntity, "validation_failed", "Beberapa parameter tidak valid.",
			map[string]any{"fields": p.fields})
		return
	}
	var result any
	err := d.DB.View(r.Context(), func(tx *sql.Tx) (err error) {
		result, err = fn(r.Context(), tx, user.ID)
		return err
	})
	switch {
	case errors.Is(err, errRefused):
	case errors.Is(err, ErrCursor):
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Cursor tidak valid untuk pencarian ini. Muat ulang dari halaman pertama.")
	case err != nil:
		httpx.WriteInternalError(w, r, d.Logger, err)
	default:
		httpx.WriteJSON(w, http.StatusOK, result)
	}
}

// params reads query parameters and collects what is wrong with them.
type params struct {
	values    url.Values
	malformed string            // message for 400
	fields    map[string]string // messages for 422
}

func parseParams(r *http.Request) *params {
	values, err := url.ParseQuery(r.URL.RawQuery)
	p := &params{values: values, fields: map[string]string{}}
	if err != nil {
		p.malformed = "Parameter URL tidak bisa dibaca."
	}
	return p
}

func (p *params) invalid(name, message string) { p.fields[name] = message }

func (p *params) text(name string, maxRunes int) string {
	s := p.values.Get(name)
	if utf8.RuneCountInString(s) > maxRunes {
		p.invalid(name, "maksimal "+strconv.Itoa(maxRunes)+" karakter")
	}
	return s
}

// texts returns all values of a parameter that may be repeated.
func (p *params) texts(name string, maxRunes int) []string {
	list := p.values[name]
	if len(list) > maxValues {
		p.invalid(name, "maksimal "+strconv.Itoa(maxValues)+" nilai")
	}
	for _, s := range list {
		if utf8.RuneCountInString(s) > maxRunes {
			p.invalid(name, "setiap nilai maksimal "+strconv.Itoa(maxRunes)+" karakter")
		}
	}
	return list
}

// rating returns 0 if the parameter is not there.
func (p *params) rating(name string) int64 {
	s := p.values.Get(name)
	if s == "" {
		return 0
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 || n > 5 {
		p.invalid(name, "harus antara 1 dan 5")
	}
	return n
}

// boolean returns nil if the parameter is not there.
func (p *params) boolean(name string) *bool {
	if !p.values.Has(name) {
		return nil
	}
	s := p.values.Get(name)
	if s != "true" && s != "false" {
		p.invalid(name, "harus true atau false")
		return nil
	}
	value := s == "true"
	return &value
}

func (p *params) limit(def, maximum int) int {
	s := strings.TrimSpace(p.values.Get("limit"))
	if s == "" {
		return def
	}
	n, err := strconv.Atoi(s)
	if errors.Is(err, strconv.ErrSyntax) {
		p.malformed = "Parameter limit harus berupa angka."
	} else if err != nil || n < 1 || n > maximum {
		p.invalid("limit", "harus antara 1 dan "+strconv.Itoa(maximum))
	}
	return n
}
