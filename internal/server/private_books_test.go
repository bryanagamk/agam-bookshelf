package server_test

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"go.yaml.in/yaml/v3"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// privateProbe is a request that would show something of the private book 2 if the
// operation forgot to check who may see it (PRD D48).
type privateProbe struct {
	method, path, contentType, body string
	// seenBy are the accounts for which book 2 does make a difference; nil means the
	// uploader and the admin. It proves that the request is about the book at all.
	seenBy []string
	setup  string // SQL to run first, in a library of its own
}

// startedSeries puts all books in one series, the book 2 first. Everybody has finished
// the book 1 and nobody reads the book 3, which is therefore next without the book 2.
const startedSeries = `UPDATE books SET series = 'Seri Umum', series_index = CASE id WHEN 2 THEN 0 ELSE id END;
	INSERT OR REPLACE INTO reading_progress (user_id, book_id, status, client_updated_at, updated_at) SELECT id, 1, 'finished', '2026-12-10', '2026-12-10' FROM users;
	UPDATE reading_progress SET status = 'unread' WHERE book_id = 3`

// today is the same in all requests and libraries, also at midnight.
var today = time.Now().UTC().Format(time.DateOnly)

// readSeries is startedSeries where everybody has read the books 1 and 2 to the end, and
// the book 2 last.
var readSeries = startedSeries + `;
	INSERT INTO book_reads (user_id, book_id, finished_day, days) SELECT u.id, b.id, date('` + today + `', (b.id - 4) || ' days'), 3 FROM users u, (SELECT 1 AS id UNION SELECT 2) b;
	INSERT INTO reading_days SELECT id, date('` + today + `', '-2 days'), 2, '1-90', 90 FROM users`

// readBefore is a series in which everybody has just finished the book 1, and the book 2
// would be next, before the book 3.
var readBefore = startedSeries + `;
	UPDATE books SET series_index = id;
	INSERT INTO book_reads (user_id, book_id, finished_day, days) SELECT id, 1, '` + today + `', 3 FROM users`

// halfRead is a book 2 that everybody has read and marked as finished, which nobody has
// evaluated yet.
var halfRead = `INSERT OR REPLACE INTO reading_progress (user_id, book_id, status, client_updated_at, updated_at)
		SELECT u.id, b.id, 'finished', '2026-12-10', '2026-12-10' FROM users u, books b WHERE b.id = 2;
	INSERT INTO reading_days SELECT id, '` + today + `', 2, '1-90', 90 FROM users`

func probeGet(path string, seenBy ...string) privateProbe {
	return privateProbe{method: http.MethodGet, path: path, seenBy: seenBy}
}

func probeSend(method, path, body string, seenBy ...string) privateProbe {
	return privateProbe{method: method, path: path, contentType: "application/json", body: body, seenBy: seenBy}
}

const (
	hiddenHash = "0000000000000000000000000000000000000000000000000000000000000002"
	importFile = "---\nagam_annotations: 1\nbook_sha256: \"" + hiddenHash + "\"\n---\n"
	progress   = `{"page":3,"percentage":3,"client_updated_at":"2026-12-24T10:00:00Z"}`
)

// reading is a record of today for a page of the book 2.
func reading(page int) string {
	return fmt.Sprintf(`{"book_id":2,"day":%q,"pages":[%d]}`, today, page)
}

// privateProbes has the requests for every operation of the API that takes or
// returns a book, or something that belongs to one.
var privateProbes = map[string][]privateProbe{
	"listBooks": {
		probeGet("/books"), probeGet("/books?sort=title"), probeGet("/books?sort=last_read"), probeGet("/books?sort=series"),
		probeGet("/books?sort=title&limit=1"), probeGet("/books?sort=series&limit=1"), probeGet("/books?limit=2"), // cursors
		probeGet("/books?q=gelap"), probeGet("/books?q=g"), probeGet("/books?q=buku"), probeGet("/books?q=buku&limit=1", noOne), // the cursor must not tell the score
		probeGet("/books?q=gelap&sort=newest"), probeGet("/books?q=gelap&sort=title"), probeGet("/books?q=gelap&sort=last_read"),
		probeGet("/books?author=Penulis+Gelap"), probeGet("/books?tag=gelap"), probeGet("/books?series=Seri+Gelap"),
		probeGet("/books?publisher=Penerbit+Gelap"), probeGet("/books?language=jv"), probeGet("/books?min_rating=5"),
		probeGet("/books?download_allowed=true"), probeGet("/books?uploaded_by_me=true", "uploader"), probeGet("/books?uploaded_by_me=true&q=gelap", "uploader"),
	},
	"updateBooks":          {probeSend("PATCH", "/books", `{"ids":[2],"download_allowed":false}`, "admin")},
	"deleteBooks":          {probeSend("POST", "/books/delete", `{"ids":[2]}`, "admin")},
	"getBooksDeleteImpact": {probeSend("POST", "/books/delete-impact", `{"ids":[2]}`, "admin")},
	"listContinueReading":  {probeGet("/books/continue-reading", "uploader"), probeGet("/books/continue-reading?limit=1", "uploader")},
	"getBook":              {probeGet("/books/2")},
	"updateBook":           {probeSend("PATCH", "/books/2", `{"title":"Baru"}`), probeSend("PATCH", "/books/2", `{"is_private":false}`)},
	"deleteBook":           {probeSend("DELETE", "/books/2", "")},
	"getBookFile":          {probeGet("/books/2/file"), probeGet("/books/2/file?disposition=attachment")},
	"getBookCover":         {probeGet("/books/2/cover"), probeGet("/books/2/cover?v=0")},
	"replaceBookCover":     {{method: "PUT", path: "/books/2/cover", contentType: "text/plain", body: "x"}}, // 415 for whoever may
	"getBookDeleteImpact":  {probeGet("/books/2/delete-impact")},
	"enrichBook":           {probeGet("/books/2/enrich?title=&author=&isbn=")}, // 422, asks no provider
	"listAuthors":          {probeGet("/authors"), probeGet("/authors?q=penulis"), probeGet("/authors?sort=book_count"), probeGet("/authors?limit=1&sort=book_count")},
	"listTags":             {probeGet("/tags"), probeGet("/tags?q=g"), probeGet("/tags?sort=book_count")},
	"listSeries":           {probeGet("/series"), probeGet("/series?q=seri"), probeGet("/series?sort=book_count")},
	"listContinueSeries": {
		{method: "GET", path: "/series/continue", setup: startedSeries}, {method: "GET", path: "/series/continue?limit=1", setup: startedSeries + "; UPDATE reading_progress SET status = 'finished' WHERE book_id = 2"},
		{method: "GET", path: "/series", setup: startedSeries},
	},
	"listPublishers":     {probeGet("/publishers"), probeGet("/publishers?q=pen"), probeGet("/publishers?sort=book_count")},
	"listLanguages":      {probeGet("/languages"), probeGet("/languages?q=j"), probeGet("/languages?sort=book_count")},
	"getProgress":        {probeGet("/books/2/progress")},
	"putProgress":        {probeSend("PUT", "/books/2/progress", progress), probeSend("PUT", "/books/2/progress", `{"page":999,"percentage":3,"client_updated_at":"2026-12-24T10:00:00Z"}`)},
	"postProgressBeacon": {{method: "POST", path: "/books/2/progress", contentType: "text/plain", body: progress}},
	"recordReading":      {probeSend("POST", "/reading", reading(999)), probeSend("POST", "/reading", reading(3), noOne)}, // only who sees it is told its length
	"getAchievements": {
		{method: "GET", path: "/achievements?today=" + today, setup: startedSeries}, {method: "GET", path: "/achievements?today=" + today, setup: readSeries}, {method: "GET", path: "/achievements?today=" + today, setup: halfRead},
		{method: "GET", path: "/achievements?today=" + today, setup: readBefore},
		{method: "GET", path: "/achievements?today=" + today, setup: readSeries + "; INSERT INTO badges SELECT id, 'series', '2026-12-01' FROM users"},
	},
	"updateAchievements": {
		probeSend("PATCH", "/achievements", `{"celebrated_book_id":2}`, noOne),
		{method: "PATCH", path: "/achievements", contentType: "application/json", body: `{"celebrated_book_id":2}`, seenBy: []string{noOne}, setup: readSeries},
	},
	"listShelves":           {probeGet("/shelves")}, // the public shelf 1 of the uploader, the shelf 2 of the reader
	"getShelf":              {probeGet("/shelves/1")},
	"updateShelf":           {probeSend("PATCH", "/shelves/1", `{"name":"Umum"}`, "uploader"), probeSend("PATCH", "/shelves/2", `{"name":"Rakku"}`, noOne)},
	"listShelfBooks":        {probeGet("/shelves/1/books"), probeGet("/shelves/1/books?q=gelap"), probeGet("/shelves/1/books?limit=1&sort=title"), probeGet("/shelves/1/books?limit=1&sort=series"), probeGet("/shelves/2/books", noOne)},
	"addBookToShelf":        {probeSend("POST", "/shelves/3/books/2", "", noOne), probeSend("POST", "/shelves/1/books/2", "", "uploader")},
	"removeBookFromShelf":   {probeSend("DELETE", "/shelves/2/books/2", "", noOne)}, // 204 for any id
	"getBookAnnotations":    {probeGet("/books/2/annotations")},
	"listPublicAnnotations": {probeGet("/books/2/annotations/public")},
	"exportBookAnnotations": {probeGet("/books/2/annotations/export")},
	"searchAnnotations": {
		probeGet("/annotations", "uploader"), probeGet("/annotations?limit=1", "uploader"), probeGet("/annotations?q=gelap", "uploader"),
		probeGet("/annotations?book_id=2", "uploader"), probeGet("/annotations?type=note", noOne), probeGet("/annotations?type=page_note&q=gelap", noOne),
	},
	"listAnnotatedBooks": {probeGet("/annotations/books", "uploader")},
	"importAnnotations": {
		{method: "POST", path: "/annotations/import?dry_run=true", contentType: "text/markdown", body: importFile}, {method: "POST", path: "/annotations/import", contentType: "text/markdown", body: importFile},
	},
	"createBookmark":  {probeSend("POST", "/bookmarks", `{"book_id":2,"page":4}`), probeSend("POST", "/bookmarks", `{"book_id":2,"page":999}`)},
	"getBookmark":     {probeGet("/bookmarks/1", noOne)}, // 1 is the reader's
	"updateBookmark":  {probeSend("PATCH", "/bookmarks/1", `{"label":"x"}`, noOne)},
	"deleteBookmark":  {probeSend("DELETE", "/bookmarks/1", "", noOne)},
	"createHighlight": {probeSend("POST", "/highlights", `{"book_id":2,"page":4,"quote":"x","rects":[[0,0,1,1]]}`)},
	// 1 is the reader's, 2 a public one of the uploader.
	"getHighlight":    {probeGet("/highlights/1", noOne), probeGet("/highlights/2", "uploader")},
	"updateHighlight": {probeSend("PATCH", "/highlights/1", `{"color":"blue"}`, noOne), probeSend("PATCH", "/highlights/2", `{"color":"blue"}`)},
	"deleteHighlight": {probeSend("DELETE", "/highlights/1", "", noOne), probeSend("DELETE", "/highlights/2", "")},
	"createNote": {
		probeSend("POST", "/notes", `{"book_id":2,"page":4,"body":"x"}`), probeSend("POST", "/notes", `{"book_id":2,"highlight_id":1,"body":"x"}`, noOne),
		probeSend("POST", "/notes", `{"book_id":1,"highlight_id":2,"body":"x"}`, "admin"), // 403: a public highlight of somebody else
	},
	"getNote":                {probeGet("/notes/1", noOne), probeGet("/notes/2", "uploader")},
	"updateNote":             {probeSend("PATCH", "/notes/1", `{"body":"x"}`, noOne), probeSend("PATCH", "/notes/2", `{"body":"x"}`)},
	"deleteNote":             {probeSend("DELETE", "/notes/1", "", noOne), probeSend("DELETE", "/notes/2", "")},
	"listBookReviews":        {probeGet("/books/2/reviews")},
	"saveMyReview":           {probeSend("PUT", "/books/2/reviews/mine", `{"rating":4}`, "uploader")},
	"deleteReview":           {probeSend("DELETE", "/reviews/1", "")}, // of the reader: 403 or 204 for whoever sees it
	"listUserReading":        {probeGet("/users/4/reading", "admin")},
	"listUserShelves":        {probeGet("/users/4/shelves", "admin")},
	"listUserShelfBooks":     {probeGet("/users/4/shelves/2/books", "admin")},
	"listUserAnnotatedBooks": {probeGet("/users/4/annotations/books", "admin")},
	"getUserBookAnnotations": {probeGet("/users/4/books/2/annotations", "admin")},
}

const noOne = "no one"

// withoutBooks are the operations that neither take nor return a book, or
// anything of one, and why the others in it are safe.
var withoutBooks = map[string]string{
	"getHealth": "", "login": "", "logout": "", "getMe": "", "updateMe": "", "changeMyPassword": "",
	"listUsers": "", "createUser": "", "getUser": "", "updateUser": "", "deleteUser": "", "resetUserPassword": "",
	"listInvitations": "", "createInvitation": "", "withdrawInvitation": "", "checkInvitation": "", "acceptInvitation": "",
	"createShelf":    "a new shelf is empty",
	"deleteShelf":    "answers 204 for an own shelf, whatever is on it",
	"createUpload":   "knows nothing but the file name",
	"completeUpload": "says that the file exists, but not which book it is: TestPrivateDuplicate in internal/book",
}

// newPrivateWorld is a library with the book 2 of user 2: private, public or not
// there at all, together with everything that belongs to it. All else is the same.
func newPrivateWorld(t *testing.T, book string) (http.Handler, *db.DB) {
	t.Helper()
	d, ctx := dbtest.New(t), context.Background()
	if err := d.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO users (id, email, display_name, password_hash, role) VALUES (1, 'a@x.id', 'Admin', '', 'admin'), (2, 'u@x.id', 'Pengunggah', '', 'contributor'),
				(3, 'k@x.id', 'Kontributor', '', 'contributor'), (4, 'p@x.id', 'Pembaca', '', 'reader');
			INSERT INTO books (id, title, description, storage_key, cover_key, file_size_bytes, file_sha256, page_count, series, publisher, language, authors_text, tags_text, uploaded_by, download_allowed, created_at, updated_at) VALUES
				(1, 'Buku Satu', '', 'books/00000000-0000-4000-8000-000000000001.pdf', 'covers/00000000-0000-4000-8000-000000000001.jpg', 1, printf('%064d', 1), 100, 'Seri Umum', 'Penerbit Umum', 'id', 'Andi', 'umum', 1, 1, '2026-12-01', '2026-12-01'),
				(2, 'Buku Gelap', 'gelap gulita', 'books/00000000-0000-4000-8000-000000000002.pdf', 'covers/00000000-0000-4000-8000-000000000002.jpg', 1, printf('%064d', 2), 100, 'Seri Gelap', 'Penerbit Gelap', 'jv', 'Penulis Gelap, Andi', 'gelap, umum', 2, 1, '2026-12-02', '2026-12-02'),
				(3, 'Buku Tiga', 'tiga', 'books/00000000-0000-4000-8000-000000000003.pdf', '', 1, printf('%064d', 3), 100, 'Seri Umum', 'Penerbit Umum', 'id', 'Andi', 'umum', NULL, 0, '2026-12-03', '2026-12-03');
			INSERT INTO authors (id, name) VALUES (1, 'Penulis Gelap'), (2, 'Andi');
			INSERT INTO tags (id, name) VALUES (1, 'gelap'), (2, 'umum');
			INSERT INTO book_authors (book_id, author_id) VALUES (1, 2), (2, 1), (2, 2), (3, 2);
			INSERT INTO book_tags (book_id, tag_id) VALUES (1, 2), (2, 1), (2, 2), (3, 2);
			INSERT INTO reading_progress (user_id, book_id, page, percentage, status, client_updated_at, updated_at) VALUES
				(2, 2, 8, 8, 'reading', '2026-12-09', '2026-12-09'), (3, 2, 9, 9, 'reading', '2026-12-09', '2026-12-09'), (4, 2, 9, 9, 'reading', '2026-12-09', '2026-12-09'),
				(3, 3, 5, 5, 'reading', '2026-12-08', '2026-12-08'), (4, 1, 5, 5, 'reading', '2026-12-08', '2026-12-08');
			INSERT INTO shelves (id, user_id, name, is_public) VALUES (1, 2, 'Umum', 1), (2, 4, 'Rakku', 0), (3, 3, 'Rak Tiga', 0);
			INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, 1), (1, 2), (2, 2), (2, 3);
			INSERT INTO bookmarks (id, user_id, book_id, page, label, created_at) VALUES (1, 4, 2, 5, 'gelap', '2026-12-05'), (2, 4, 1, 5, '', '2026-12-05');
			INSERT INTO highlights (id, user_id, book_id, page, quote, rects, is_public, created_at, updated_at) VALUES
				(1, 4, 2, 6, 'kutipan gelap', '[[0,0,1,1]]', 0, '2026-12-06', '2026-12-06'), (2, 2, 2, 7, 'gelap umum', '[[0,0,1,1]]', 1, '2026-12-06', '2026-12-06'),
				(3, 2, 1, 7, 'terang', '[[0,0,1,1]]', 1, '2026-12-06', '2026-12-06'), (4, 4, 1, 7, 'terang', '[[0,0,1,1]]', 0, '2026-12-05', '2026-12-05');
			INSERT INTO notes (id, user_id, book_id, highlight_id, page, body, is_public, created_at, updated_at) VALUES
				(1, 4, 2, NULL, 9, 'catatan gelap', 0, '2026-12-06', '2026-12-06'), (2, 2, 2, NULL, 9, 'gelap umum', 1, '2026-12-06', '2026-12-06'),
				(3, 4, 2, 1, 6, 'komentar gelap', 0, '2026-12-06', '2026-12-06'), (4, 4, 1, NULL, 9, 'terang', 0, '2026-12-05', '2026-12-05');
			INSERT INTO reviews (id, user_id, book_id, rating, comment, created_at, updated_at) VALUES
				(1, 4, 2, 5, 'gelap', '2026-12-07', '2026-12-07'), (2, 4, 1, 5, '', '2026-12-07', '2026-12-07')`); err != nil {
			return err
		}
		for _, fts := range []struct {
			index db.FTS
			rows  int64
		}{{db.BooksFTS, 3}, {db.HighlightsFTS, 4}, {db.NotesFTS, 4}} {
			for id := int64(1); id <= fts.rows; id++ {
				if err := fts.index.Insert(ctx, tx, id); err != nil {
					return err
				}
			}
		}
		switch book {
		case "private":
			_, err := tx.ExecContext(ctx, "UPDATE books SET is_private = 1 WHERE id = 2")
			return err
		case "missing":
			if _, err := tx.ExecContext(ctx, "DELETE FROM book_authors WHERE author_id = 1; DELETE FROM book_tags WHERE tag_id = 1; DELETE FROM authors WHERE id = 1; DELETE FROM tags WHERE id = 1"); err != nil {
				return err
			}
			return db.DeleteBook(ctx, tx, 2)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	store, err := storage.NewLocalFS(storage.LocalFSOptions{Dir: t.TempDir(), BaseURL: "http://localhost/_storage"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	users := map[string]auth.User{"admin": {ID: 1, Role: auth.RoleAdmin}, "uploader": {ID: 2, Role: auth.RoleContributor}, "contributor": {ID: 3, Role: auth.RoleContributor}, "reader": {ID: 4, Role: auth.RoleReader}}
	return server.New(fstest.MapFS{"index.html": {}}, &app.Deps{
		Config: &config.Config{AppBaseURL: "http://localhost", MaxUploadMB: 1}, DB: d, Storage: store, Logger: slog.New(slog.DiscardHandler),
		Authenticate: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), users[r.Header.Get("Test-User")])))
			})
		},
	}), d
}

// world is a new library for this request alone.
func (p privateProbe) world(t *testing.T, book string) http.Handler {
	t.Helper()
	h, d := newPrivateWorld(t, book)
	if p.setup != "" {
		if err := d.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(t.Context(), p.setup)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	return h
}

// answer returns everything that the client gets, except what differs between any
// two requests.
func (p privateProbe) answer(t *testing.T, h http.Handler, as string) string {
	t.Helper()
	r := httptest.NewRequest(p.method, "/api"+p.path, strings.NewReader(p.body))
	r.Header.Set("Test-User", as)
	r.Header.Set("Origin", "http://localhost")
	if p.contentType != "" {
		r.Header.Set("Content-Type", p.contentType)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code >= 500 || rec.Code == http.StatusMethodNotAllowed || rec.Code == http.StatusTooManyRequests {
		t.Fatalf("%s %s as %s: %d %s", p.method, p.path, as, rec.Code, rec.Body)
	}
	rec.Header().Del("X-Request-Id")
	var b bytes.Buffer
	fmt.Fprintf(&b, "%d\n", rec.Code)
	_ = rec.Header().Write(&b) // sorted
	b.Write(rec.Body.Bytes())
	return b.String()
}

// Every operation of the contract must be in one of the lists above. For those with
// books, outsiders get exactly the same answers as from a library that never had
// the private book, whereas its uploader and the admins see it.
func TestPrivateBooksPerOperation(t *testing.T) {
	spec, err := os.ReadFile("../../api/dist/openapi.bundled.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		Paths map[string]map[string]yaml.Node
	}
	if err := yaml.Unmarshal(spec, &contract); err != nil {
		t.Fatal(err)
	}
	operations := map[string]bool{}
	for _, path := range contract.Paths {
		for method, node := range path {
			if method == "parameters" {
				continue
			}
			var operation struct {
				ID string `yaml:"operationId"`
			}
			if err := node.Decode(&operation); err != nil {
				t.Fatal(err)
			}
			operations[operation.ID] = true
			_, exempt := withoutBooks[operation.ID]
			if exempt == (len(privateProbes[operation.ID]) > 0) {
				t.Errorf("%s: does it check that the user may see the book (package access)? Add a request to privateProbes, or the operation to withoutBooks", operation.ID)
			}
		}
	}
	for id := range maps.Keys(privateProbes) {
		if !operations[id] {
			t.Errorf("%s is not in the contract", id)
		}
	}

	names := slices.Sorted(maps.Keys(privateProbes))
	each := func(fn func(name string, p privateProbe)) {
		for _, name := range names {
			for _, p := range privateProbes[name] {
				fn(name+" "+p.method+" "+p.path, p)
			}
		}
	}
	private, d := newPrivateWorld(t, "private")
	missing, _ := newPrivateWorld(t, "missing")

	// Who sees the book gets another answer. Writes need a library of their own.
	each(func(name string, p privateProbe) {
		seenBy := p.seenBy
		if seenBy == nil {
			seenBy = []string{"uploader", "admin"}
		}
		for _, as := range seenBy {
			if as == noOne {
				continue
			}
			a, b := private, missing
			if p.method != http.MethodGet || p.setup != "" {
				a, b = p.world(t, "private"), p.world(t, "missing")
			}
			if got := p.answer(t, a, as); got == p.answer(t, b, as) {
				t.Errorf("%s: %s does not see the book:\n%s", name, as, got)
			}
		}
	})
	each(func(name string, p privateProbe) {
		for _, as := range []string{"contributor", "reader"} {
			a, b := private, missing
			if p.setup != "" {
				a, b = p.world(t, "private"), p.world(t, "missing")
			}
			got, want := p.answer(t, a, as), p.answer(t, b, as)
			if got != want {
				t.Errorf("%s: %s gets\n%s\nand without the book\n%s", name, as, got, want)
			}
			if strings.Contains(strings.ToLower(got), "gelap") && !strings.Contains(p.body, "gelap") {
				t.Errorf("%s: %s reads %s", name, as, got)
			}
		}
	})

	// The writes of outsiders have left everything that belongs to the book, except
	// that the reader took it off a shelf.
	for query, want := range map[string]int{
		"SELECT count(*) FROM reading_progress WHERE book_id = 2 AND page = 9 AND user_id > 2": 2,
		"SELECT count(*) FROM bookmarks WHERE book_id = 2 AND label = 'gelap'":                 1,
		"SELECT count(*) FROM highlights WHERE book_id = 2 AND color = 'yellow'":               2,
		"SELECT count(*) FROM notes WHERE book_id = 2 AND body LIKE '%gelap%'":                 3,
		"SELECT count(*) FROM reviews WHERE book_id = 2 AND rating = 5":                        1,
		"SELECT count(*) FROM shelf_books WHERE book_id = 2":                                   1,
	} {
		var n int
		if err := d.Read().QueryRowContext(t.Context(), query).Scan(&n); err != nil || n != want {
			t.Errorf("%s: %d, %v, want %d", query, n, err, want)
		}
	}
	dbtest.CheckFTS(t, d)
}

// A book that was private for a while is, for everybody, as if it never was.
func TestPrivateBookBecomesPublicAgain(t *testing.T) {
	again, d := newPrivateWorld(t, "public")
	public, _ := newPrivateWorld(t, "public")
	set := func(value string) {
		t.Helper()
		if got := probeSend("PATCH", "/books/2", `{"is_private":`+value+`}`).answer(t, again, "uploader"); !strings.HasPrefix(got, "200\n") || !strings.Contains(got, `"is_private":`+value) {
			t.Fatal(got)
		}
	}
	set("true")
	if got := probeGet("/books/2").answer(t, again, "reader"); !strings.HasPrefix(got, "404\n") {
		t.Errorf("the reader still sees it: %s", got)
	}
	set("false")
	// It counts as an edit, which all lists show by the time.
	if err := d.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE books SET updated_at = '2026-12-02' WHERE id = 2")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for name, probes := range privateProbes {
		for _, p := range probes {
			if p.method != http.MethodGet || name == "getBookFile" || name == "getBookCover" || name == "exportBookAnnotations" { // signed or dated
				continue
			}
			for _, as := range []string{"admin", "uploader", "contributor", "reader"} {
				if got, want := p.answer(t, again, as), p.answer(t, public, as); got != want {
					t.Errorf("%s %s: %s gets\n%s\nwant\n%s", name, p.path, as, got, want)
				}
			}
		}
	}
}
