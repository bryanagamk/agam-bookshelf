package catalog

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// page is the response of every list.
type page struct {
	Items      []Book  `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

func (p page) next() string {
	if p.NextCursor == nil {
		return ""
	}
	return *p.NextCursor
}

func newHandler(d *db.DB) http.Handler {
	r := chi.NewRouter()
	Register(r, &app.Deps{DB: d, Logger: slog.New(slog.DiscardHandler)})
	return r
}

// request is a GET by the user, or by nobody if userID is 0.
func request(userID int64, target string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, target, nil)
	if userID != 0 {
		r = r.WithContext(auth.WithUser(r.Context(), auth.User{ID: userID, Role: auth.RoleReader}))
	}
	return r
}

func get(t testing.TB, h http.Handler, userID int64, target string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, request(userID, target))
	return rec
}

func decode[T any](t testing.TB, rec *httptest.ResponseRecorder) (v T) {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("%v in %s", err, rec.Body)
	}
	return v
}

func ids(books []Book) []int64 {
	list := make([]int64, len(books))
	for i, b := range books {
		list[i] = b.ID
	}
	return list
}

// search returns the ids of the first 100 books for these query parameters.
func search(t testing.TB, h http.Handler, params ...string) []int64 {
	t.Helper()
	return ids(decode[page](t, get(t, h, 1, "/books?limit=100&"+query(params...))).Items)
}

// query encodes names and values that alternate.
func query(params ...string) string {
	v := url.Values{}
	for i := 0; i < len(params); i += 2 {
		v.Add(params[i], params[i+1])
	}
	return v.Encode()
}

func wantIDs(t testing.TB, what string, got []int64, want ...int64) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("%s: got books %v, want %v", what, got, want)
	}
}

func TestBookCard(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	addUser(t, d, 1)
	addUser(t, d, 2)
	list := addBooks(t, d,
		testBook{Title: "Bumi Manusia", Series: "Tetralogi Buru", SeriesIndex: 1.5, CoverKey: "covers/a.jpg",
			Authors: []string{"Zed", "Andi"}, Tags: []string{"sejarah", "Novel"}},
		testBook{Title: "Polos"})
	setProgress(t, d, 1, list[0], "reading", testTime.Add(time.Hour))
	setProgress(t, d, 2, list[1], "finished", testTime)

	want := `{"items":[
		{"id":2,"title":"Polos","authors":[],"tags":[],"series":null,"series_index":null,"language":"id","published_year":null,"page_count":100,"download_allowed":false,"is_private":false,
		 "cover_url":null,"progress":null,"created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"},
		{"id":1,"title":"Bumi Manusia","authors":["Zed","Andi"],"tags":["Novel","sejarah"],"series":"Tetralogi Buru","series_index":1.5,"language":"id",
		 "published_year":null,"page_count":100,"download_allowed":false,"is_private":false,"cover_url":"` + *CoverURL(1, "covers/a.jpg") + `",
		 "progress":{"book_id":1,"page":7,"percentage":7.5,"status":"reading","client_updated_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T01:00:00Z"},
		 "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}],"next_cursor":null}`
	got := decode[any](t, get(t, h, 1, "/books"))
	var wantValue any
	if err := json.Unmarshal([]byte(want), &wantValue); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, wantValue) {
		t.Errorf("got  %v\nwant %v", got, wantValue)
	}
	dbtest.CheckFTS(t, d)
}

func TestCoverURLChangesWithTheCover(t *testing.T) {
	a, b := *CoverURL(1, "covers/a.jpg"), *CoverURL(1, "covers/b.jpg")
	if a == b || !strings.HasPrefix(a, "/api/books/1/cover?v=") || strings.Contains(a, "a.jpg") {
		t.Errorf("cover URLs %q and %q", a, b)
	}
}

func TestEmptyLibrary(t *testing.T) {
	h := newHandler(dbtest.New(t))
	for _, target := range []string{"/books", "/books?sort=title", "/books?sort=last_read", "/books?q=x", "/authors", "/tags", "/series", "/publishers", "/languages"} {
		if got := strings.TrimSpace(get(t, h, 1, target).Body.String()); got != `{"items":[],"next_cursor":null}` {
			t.Errorf("%s: %s", target, got)
		}
	}
	if got := strings.TrimSpace(get(t, h, 1, "/books/continue-reading").Body.String()); got != `{"items":[]}` {
		t.Errorf("continue-reading: %s", got)
	}
}

func TestErrors(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	cases := []struct {
		userID int64
		target string
		status int
		code   string
		field  string
	}{
		{0, "/books", 401, "unauthorized", ""},
		{0, "/books/continue-reading", 401, "unauthorized", ""},
		{0, "/authors", 401, "unauthorized", ""},
		{0, "/tags", 401, "unauthorized", ""},
		{0, "/series", 401, "unauthorized", ""},
		{0, "/publishers", 401, "unauthorized", ""},
		{0, "/languages", 401, "unauthorized", ""},
		{1, "/books?limit=0", 422, "validation_failed", "limit"},
		{1, "/books?limit=101", 422, "validation_failed", "limit"},
		{1, "/books?limit=99999999999999999999", 422, "validation_failed", "limit"},
		{1, "/books?limit=x", 400, "bad_request", ""},
		{1, "/books?q=%zz", 400, "bad_request", ""},
		{1, "/books?sort=random", 422, "validation_failed", "sort"},
		{1, "/books?" + query("q", strings.Repeat("é", 201)), 422, "validation_failed", "q"},
		{1, "/books?" + query("author", strings.Repeat("a", 201)), 422, "validation_failed", "author"},
		{1, "/books?" + query("tag", strings.Repeat("a", 51)), 422, "validation_failed", "tag"},
		{1, "/books?" + query("series", strings.Repeat("a", 201)), 422, "validation_failed", "series"},
		{1, "/books?" + query("language", strings.Repeat("a", 201)), 422, "validation_failed", "language"},
		{1, "/books?" + query("publisher", "a", "publisher", strings.Repeat("a", 201)), 422, "validation_failed", "publisher"},
		{1, "/books?" + strings.Repeat("tag=a&", 21), 422, "validation_failed", "tag"},
		{1, "/books?" + strings.Repeat("language=a&", 21), 422, "validation_failed", "language"},
		{1, "/books?min_rating=0", 422, "validation_failed", "min_rating"},
		{1, "/books?min_rating=6", 422, "validation_failed", "min_rating"},
		{1, "/books?min_rating=4.5", 422, "validation_failed", "min_rating"},
		{1, "/books?cursor=!!", 400, "bad_request", ""},
		{1, "/books?cursor=AAAA", 400, "bad_request", ""},
		{1, "/books?cursor=" + strings.Repeat("A", 513), 400, "bad_request", ""},
		{1, "/books/continue-reading?limit=25", 422, "validation_failed", "limit"},
		{1, "/authors?" + query("q", strings.Repeat("a", 101)), 422, "validation_failed", "q"},
		{1, "/tags?limit=0", 422, "validation_failed", "limit"},
		{1, "/series?cursor=AAAA", 400, "bad_request", ""},
		{1, "/publishers?sort=newest", 422, "validation_failed", "sort"},
	}
	check := func(userID int64, target string, status int, code, field string) {
		t.Helper()
		rec := get(t, h, userID, target)
		var body struct {
			Error struct {
				Code, Message string
				Details       struct{ Fields map[string]string }
			}
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if rec.Code != status || body.Error.Code != code || body.Error.Message == "" || (field != "" && body.Error.Details.Fields[field] == "") {
			t.Errorf("%.60s: %d %s, want %d %s %s", target, rec.Code, rec.Body, status, code, field)
		}
	}
	for _, c := range cases {
		check(c.userID, c.target, c.status, c.code, c.field)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	check(1, "/books", 500, "internal_error", "")
}

func TestFilters(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	list := addBooks(t, d,
		testBook{Title: "Satu", Series: "S", Authors: []string{"Ani", "Budi"}, Tags: []string{"novel"}},
		testBook{Title: "Dua", Series: "s", Authors: []string{"Budi"}, Tags: []string{"novel", "lama"}},
		testBook{Title: "Tiga", Series: "S", Authors: []string{"Bud"}, Tags: []string{"lama"}})
	a, b, c := list[0], list[1], list[2]
	wantIDs(t, "author", search(t, h, "author", "Budi"), b, a)
	wantIDs(t, "tag", search(t, h, "tag", "lama"), c, b)
	wantIDs(t, "series", search(t, h, "series", "S"), c, a)
	wantIDs(t, "all", search(t, h, "author", "Budi", "tag", "novel", "series", "S"), a)
	wantIDs(t, "with search", search(t, h, "author", "Budi", "q", "dua"), b)
	wantIDs(t, "with search by title", search(t, h, "tag", "novel", "q", "nov", "sort", "title"), b, a)
	wantIDs(t, "unknown", search(t, h, "author", "Nobody"))
	wantIDs(t, "quote", search(t, h, "author", "' OR 1=1 --"))
	wantIDs(t, "empty filters", search(t, h, "author", "", "tag", "", "series", "", "cursor", "", "sort", ""), c, b, a)

	addUser(t, d, 1)
	exec(t, d, "INSERT INTO shelves (id, user_id, name) VALUES (1, 1, 'a'), (2, 1, 'b')")
	exec(t, d, "INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, ?), (1, ?), (2, ?)", a, c, b)
	rec := httptest.NewRecorder()
	deps := &app.Deps{DB: d, Logger: slog.New(slog.DiscardHandler)}
	allow := func(context.Context, *sql.Tx) error { return nil }
	_ = ServeBooks(rec, request(1, "/x?limit=1"), deps, 1, allow)
	first := decode[page](t, rec)
	wantIDs(t, "shelf", ids(first.Items), c)
	rec = httptest.NewRecorder()
	_ = ServeBooks(rec, request(1, "/x?limit=1&cursor="+first.next()), deps, 1, allow)
	wantIDs(t, "shelf page 2", ids(decode[page](t, rec).Items), a)
	if rec := get(t, h, 1, "/books?limit=1&cursor="+first.next()); rec.Code != http.StatusBadRequest {
		t.Errorf("cursor of a shelf used for the catalog: status %d", rec.Code)
	}
	dbtest.CheckFTS(t, d)
}

func TestFiltersWithManyValues(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	list := addBooks(t, d,
		testBook{Title: "Satu", Language: "id", Publisher: "Gramedia", Authors: []string{"Ani", "Budi"}, Tags: []string{"novel", "lama"}},
		testBook{Title: "Dua", Language: "en", Publisher: `O'Reilly, "Media" & Co`, Authors: []string{"Budi"}, Tags: []string{"novel"}},
		testBook{Title: "Tiga", Language: "en-US", Publisher: "Media", Authors: []string{"King, Jr."}, Tags: []string{"a,b"}},
		testBook{Title: "Empat", Language: "und", Tags: []string{"a"}})
	a, b, c, e := list[0], list[1], list[2], list[3]
	for _, tc := range []struct {
		params []string
		want   []int64
	}{
		{[]string{"language", "en"}, []int64{b}},
		{[]string{"language", "en", "language", "id"}, []int64{b, a}},
		{[]string{"publisher", "Media"}, []int64{c}},
		{[]string{"publisher", `O'Reilly, "Media" & Co`, "publisher", "Gramedia"}, []int64{b, a}},
		{[]string{"publisher", "gramedia"}, nil},
		{[]string{"tag", "novel", "tag", "lama"}, []int64{b, a}}, // a book with both appears once
		{[]string{"tag", "a,b"}, []int64{c}},
		{[]string{"tag", "a", "tag", "b"}, []int64{e}},
		{[]string{"author", "King, Jr.", "author", "Ani"}, []int64{c, a}},
		{[]string{"author", "Budi", "language", "id", "language", "und"}, []int64{a}},
		{[]string{"tag", "novel", "tag", "a", "language", "en", "language", "und", "publisher", "Gramedia"}, nil},
		{[]string{"tag", "novel", "language", "en", "author", "Budi", "publisher", `O'Reilly, "Media" & Co`}, []int64{b}},
		{[]string{"tag", "", "tag", "a"}, []int64{e}},
		{[]string{"tag", "novel", "tag", "a", "q", "dua"}, []int64{b}},
		{[]string{"language", "en", "language", "id", "sort", "title"}, []int64{b, a}},
		{[]string{"language", "en", "language", "id", "sort", "last_read"}, []int64{b, a}},
	} {
		wantIDs(t, fmt.Sprint(tc.params), search(t, h, tc.params...), tc.want...)
	}
	var many []string
	for i := range maxValues - 1 {
		many = append(many, "tag", fmt.Sprint(i))
	}
	wantIDs(t, "as many values as allowed", search(t, h, append(many, "tag", "novel")...), b, a)

	addUser(t, d, 1)
	exec(t, d, "INSERT INTO shelves (id, user_id, name) VALUES (1, 1, 'a')")
	exec(t, d, "INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, ?), (1, ?)", a, c)
	rec := httptest.NewRecorder()
	_ = ServeBooks(rec, request(1, "/x?language=en&language=en-US&publisher=Media&publisher=Gramedia"), &app.Deps{DB: d, Logger: slog.New(slog.DiscardHandler)}, 1,
		func(context.Context, *sql.Tx) error { return nil })
	wantIDs(t, "shelf", ids(decode[page](t, rec).Items), c)
	dbtest.CheckFTS(t, d)
}

func TestMinRating(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	list := addBooks(t, d,
		testBook{Title: "Lima", Language: "id"}, testBook{Title: "Empat", Language: "en"}, testBook{Title: "Hampir empat"},
		testBook{Title: "Tiga setengah"}, testBook{Title: "Satu"}, testBook{Title: "Tanpa ulasan"})
	for id := range int64(20) {
		addUser(t, d, id+1)
	}
	rate := func(book int64, ratings ...int) {
		for i, rating := range ratings {
			exec(t, d, "INSERT INTO reviews (user_id, book_id, rating) VALUES (?, ?, ?)", i+1, book, rating)
		}
	}
	rate(list[0], 5)
	rate(list[1], 5, 3)
	rate(list[2], append(slices.Repeat([]int{4}, 19), 3)...) // 3.95 is shown as 4
	rate(list[3], 5, 2)
	rate(list[4], 1)
	for _, tc := range []struct {
		params []string
		want   []int64
	}{
		{[]string{"min_rating", "5"}, []int64{list[0]}},
		{[]string{"min_rating", "4"}, []int64{list[2], list[1], list[0]}},
		{[]string{"min_rating", "3"}, []int64{list[3], list[2], list[1], list[0]}},
		{[]string{"min_rating", "1"}, []int64{list[4], list[3], list[2], list[1], list[0]}},
		{[]string{"min_rating", ""}, []int64{list[5], list[4], list[3], list[2], list[1], list[0]}},
		{[]string{"min_rating", "4", "language", "en"}, []int64{list[1]}},
		{[]string{"min_rating", "4", "q", "empat"}, []int64{list[1], list[2]}},
		{[]string{"min_rating", "4", "sort", "title"}, []int64{list[1], list[2], list[0]}},
		{[]string{"min_rating", "4", "sort", "last_read"}, []int64{list[2], list[1], list[0]}},
	} {
		wantIDs(t, fmt.Sprint(tc.params), search(t, h, tc.params...), tc.want...)
	}
	for _, target := range []string{"/books?min_rating=3", "/books?min_rating=3&sort=title"} {
		whole := ids(decode[page](t, get(t, h, 1, target)).Items)
		wantIDs(t, target+" page by page", ids(pages(t, h, target, 1)), whole...)
	}
	next := decode[page](t, get(t, h, 1, "/books?min_rating=3&limit=1")).next()
	if rec := get(t, h, 1, "/books?min_rating=4&limit=1&cursor="+next); rec.Code != http.StatusBadRequest {
		t.Errorf("cursor of another rating: status %d", rec.Code)
	}
	dbtest.CheckFTS(t, d)
}

// What is committed after the check of the access is not visible, whichever way
// the books are sorted: the owner may have made the shelf private before.
func TestShelfIsReadFromTheSnapshotOfTheCheck(t *testing.T) {
	d := dbtest.NewFile(t)
	addUser(t, d, 1)
	list := addBooks(t, d, testBook{Title: "Lama satu"}, testBook{Title: "Lama dua"}, testBook{Title: "Lama rahasia"})
	deps := &app.Deps{DB: d, Logger: slog.New(slog.DiscardHandler)}
	for _, query := range []string{"", "sort=title", "sort=last_read", "q=lama", "q=lama&sort=title"} {
		exec(t, d, "INSERT INTO shelves (id, user_id, name, is_public) VALUES (1, 1, 'a', 1)")
		exec(t, d, "INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, ?), (1, ?)", list[0], list[1])
		serve := func(cursor string, meanwhile func()) page {
			t.Helper()
			rec := httptest.NewRecorder()
			err := ServeBooks(rec, request(1, "/x?limit=1&"+query+"&cursor="+cursor), deps, 1, func(ctx context.Context, tx *sql.Tx) error {
				var public bool
				err := tx.QueryRowContext(ctx, "SELECT is_public FROM shelves WHERE id = 1").Scan(&public)
				meanwhile()
				return err
			})
			if err != nil {
				t.Fatal(err)
			}
			return decode[page](t, rec)
		}
		first := serve("", func() {})
		second := serve(first.next(), func() {
			exec(t, d, "UPDATE shelves SET is_public = 0")
			exec(t, d, "DELETE FROM shelf_books")
			exec(t, d, "INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, ?)", list[2])
		})
		got := append(ids(first.Items), ids(second.Items)...)
		slices.Sort(got)
		wantIDs(t, "shelf with "+query, got, list[0], list[1])
		if second.NextCursor != nil {
			t.Errorf("%q: there is a third page", query)
		}
		wantIDs(t, "deleted meanwhile", ids(serve("", func() { exec(t, d, "DELETE FROM shelves") }).Items), list[2])
	}

	// A refusal is left to the caller.
	rec, refusal := httptest.NewRecorder(), errors.New("no")
	err := ServeBooks(rec, request(1, "/x"), deps, 1, func(context.Context, *sql.Tx) error { return refusal })
	if !errors.Is(err, refusal) || rec.Body.Len() != 0 || len(rec.Header()) != 0 {
		t.Errorf("refused: %v, response %v %s", err, rec.Header(), rec.Body)
	}
	dbtest.CheckFTS(t, d)
}

func TestContinueReading(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	addUser(t, d, 1)
	addUser(t, d, 2)
	list := addBooks(t, d, make([]testBook, 6)...)
	setProgress(t, d, 1, list[0], "reading", testTime.Add(2*time.Hour))
	setProgress(t, d, 1, list[1], "finished", testTime.Add(3*time.Hour))
	setProgress(t, d, 1, list[2], "reading", testTime.Add(time.Hour))
	setProgress(t, d, 1, list[3], "reading", testTime.Add(2*time.Hour))
	setProgress(t, d, 1, list[4], "unread", testTime.Add(3*time.Hour))
	setProgress(t, d, 2, list[5], "reading", testTime.Add(4*time.Hour))
	target := "/books/continue-reading"
	wantIDs(t, "user 1", ids(decode[page](t, get(t, h, 1, target)).Items), list[3], list[0], list[2])
	wantIDs(t, "user 1, limit", ids(decode[page](t, get(t, h, 1, target+"?limit=1")).Items), list[3])
	wantIDs(t, "user 2", ids(decode[page](t, get(t, h, 2, target)).Items), list[5])
	wantIDs(t, "user 3", ids(decode[page](t, get(t, h, 3, target)).Items))
	dbtest.CheckFTS(t, d)
}

// Leaving a page while the catalog loads is normal and not an error.
func TestClientGoneIsNotAnError(t *testing.T) {
	var log bytes.Buffer
	r := chi.NewRouter()
	Register(r, &app.Deps{DB: dbtest.New(t), Logger: slog.New(slog.NewTextHandler(&log, nil))})
	for _, target := range []string{"/books", "/books?q=bumi", "/books/continue-reading", "/authors", "/tags", "/series", "/publishers", "/languages"} {
		req := request(1, target)
		ctx, cancel := context.WithCancel(req.Context())
		cancel()
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req.WithContext(ctx))
		if rec.Code != 499 {
			t.Errorf("%s: status %d, want 499", target, rec.Code)
		}
	}
	if s := log.String(); strings.Contains(s, "ERROR") || strings.Contains(s, "bumi") {
		t.Errorf("log: %s", s)
	}
}
