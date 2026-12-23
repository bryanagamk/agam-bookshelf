package annotation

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
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/annotation/mdcodec"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// The users of the tests.
const (
	budi  = 1
	siti  = 2
	admin = 3
)

const (
	t0 = "2026-12-22T10:00:00Z"
	t1 = "2026-12-22T10:05:00Z"
)

// api serves the routes. Books 1 and 2 have 432 pages. After each test the
// full-text indexes must match the tables.
type api struct {
	*testing.T
	db  *db.DB
	h   http.Handler
	now time.Time
	log bytes.Buffer

	// If set, meanwhile runs once: after the first query of a request that reads
	// a book, before the next one.
	meanwhile func()
}

// interleaved calls after when the first query has run.
type interleaved struct {
	db.Queryer
	after func()
}

func (q interleaved) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	rows, err := q.Queryer.QueryContext(ctx, query, args...)
	q.after()
	return rows, err
}

func (q interleaved) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	row := q.Queryer.QueryRowContext(ctx, query, args...)
	q.after()
	return row
}

func newAPI(t *testing.T) *api {
	t.Helper()
	a := &api{T: t, db: dbtest.NewFile(t), now: time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)}
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO users (email, display_name, password_hash, role)
			VALUES ('budi@x.id', 'Budi', '', 'reader'), ('siti@x.id', 'Siti Rahma', '', 'reader'), ('admin@x.id', 'Admin', '', 'admin');
			INSERT INTO books (title, storage_key, file_size_bytes, file_sha256, page_count) VALUES ('A', 'k', 1, 's1', 432), ('B', 'k', 1, 's2', 432)`); err != nil {
			return err
		}
		return errors.Join(db.BooksFTS.Insert(ctx, tx, 1), db.BooksFTS.Insert(ctx, tx, 2))
	})
	d := &app.Deps{DB: a.db, Logger: slog.New(slog.NewJSONHandler(&a.log, nil))}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var id int64
			if _, err := fmt.Sscan(r.Header.Get("Test-User"), &id); err == nil && id > 0 {
				role := auth.RoleReader
				if id == admin {
					role = auth.RoleAdmin
				}
				r = r.WithContext(auth.WithUser(r.Context(), auth.User{ID: id, Role: role}))
			}
			next.ServeHTTP(w, r)
		})
	})
	h := newHandlers(d, func() time.Time { return a.now })
	view := h.view
	h.view = func(ctx context.Context, fn func(db.Queryer) error) error {
		return view(ctx, func(q db.Queryer) error {
			return fn(interleaved{q, func() {
				if f := a.meanwhile; f != nil {
					a.meanwhile = nil
					f()
				}
			}})
		})
	}
	register(r, h)
	a.h = r
	t.Cleanup(func() { dbtest.CheckFTS(t, a.db) })
	return a
}

func (a *api) write(fn func(context.Context, *sql.Tx) error) {
	a.Helper()
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error { return fn(ctx, tx) }); err != nil {
		a.Fatal(err)
	}
}

func (a *api) count(query string, args ...any) (n int) {
	a.Helper()
	if err := a.db.Read().QueryRowContext(context.Background(), query, args...).Scan(&n); err != nil {
		a.Fatal(err)
	}
	return n
}

func (a *api) do(user int, method, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Test-User", fmt.Sprint(user))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

// want sends a request of budi and compares the whole response.
func (a *api) want(status int, method, path, body, want string) {
	a.Helper()
	rec := a.do(budi, method, path, body)
	if want == "" {
		if rec.Code != status || rec.Body.Len() > 0 {
			a.Errorf("%s %s: got %d %s, want %d without a body", method, path, rec.Code, rec.Body, status)
		}
		return
	}
	var got, expected any
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		a.Fatalf("%v in %s", err, want)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != status || !reflect.DeepEqual(got, expected) {
		a.Errorf("%s %s:\n got %d %s\nwant %d %s", method, path, rec.Code, rec.Body, status, want)
	}
}

// create returns the id of the new annotation.
func (a *api) create(user int, path, body string) int64 {
	a.Helper()
	rec := a.do(user, "POST", path, body)
	var created struct{ ID int64 }
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || rec.Code != 201 {
		a.Fatalf("POST %s %.200s: %d %s", path, body, rec.Code, rec.Body)
	}
	return created.ID
}

const notFound = `{"error":{"code":"not_found","message":"Data tidak ditemukan."}}`

func highlightJSON(page int, color string, public bool, note, created, updated string) string {
	return fmt.Sprintf(`{"id":1,"book_id":1,"page":%d,"color":%q,"quote":"Ketergantungan kode","rects":[[0.1,0.52,0.78,0.018],[0,0,1,1]],
		"is_public":%v,"note":%s,"created_at":%q,"updated_at":%q}`, page, color, public, note, created, updated)
}

const newHighlight = `{"book_id":1,"page":45,"quote":"Ketergantungan kode","rects":[[0.10,0.52,0.78,0.018],[0,-0,1,1]]`

func TestBookmarks(t *testing.T) {
	a := newAPI(t)
	bookmark := func(label string) string {
		return fmt.Sprintf(`{"id":1,"book_id":1,"page":20,"label":%q,"created_at":%q}`, label, t0)
	}
	a.want(201, "POST", "/bookmarks", `{"book_id":1,"page":20}`, bookmark(""))
	a.now = a.now.Add(5 * time.Minute)
	// Idempotent: the label changes only if it is sent.
	a.want(200, "POST", "/bookmarks", `{"book_id":1,"page":20,"label":" Mulai\nbab 3 "}`, bookmark("Mulai bab 3"))
	a.want(200, "POST", "/bookmarks", `{"book_id":1,"page":20}`, bookmark("Mulai bab 3"))
	a.want(200, "GET", "/bookmarks/1", "", bookmark("Mulai bab 3"))
	a.want(200, "PATCH", "/bookmarks/1", `{"label":""}`, bookmark(""))
	a.want(204, "DELETE", "/bookmarks/1", "", "")
	a.want(404, "DELETE", "/bookmarks/1", "", notFound)
	a.want(404, "GET", "/bookmarks/1", "", notFound)
	a.want(404, "PATCH", "/bookmarks/1", `{"label":""}`, notFound)
}

func TestHighlightWithNote(t *testing.T) {
	a := newAPI(t)
	a.want(201, "POST", "/highlights", newHighlight+`}`, highlightJSON(45, "yellow", false, "null", t0, t0))
	a.now = a.now.Add(5 * time.Minute)
	a.want(200, "PATCH", "/highlights/1", `{"color":"blue"}`, highlightJSON(45, "blue", false, "null", t0, t1))

	note := func(body string, public bool, updated string) string {
		return fmt.Sprintf(`{"id":1,"book_id":1,"highlight_id":1,"page":45,"body":%q,"is_public":%v,"created_at":%q,"updated_at":%q}`, body, public, t1, updated)
	}
	a.want(201, "POST", "/notes", `{"book_id":1,"highlight_id":1,"body":"Bandingkan"}`, note("Bandingkan", false, t1))
	a.want(409, "POST", "/notes", `{"book_id":1,"highlight_id":1,"page":45,"body":"dua"}`, `{"error":{"code":"duplicate",
		"message":"Highlight ini sudah memiliki note. Ubah note yang ada.","details":{"field":"highlight_id","existing_note_id":1}}}`)

	// The note is as visible as its highlight.
	a.want(200, "PATCH", "/highlights/1", `{"is_public":true}`, highlightJSON(45, "blue", true, note("Bandingkan", true, t1), t0, t1))
	a.want(200, "GET", "/notes/1", "", note("Bandingkan", true, t1))
	a.want(200, "PATCH", "/notes/1", `{"body":"Lihat bab 5"}`, note("Lihat bab 5", true, t1))
	a.want(422, "PATCH", "/notes/1", `{"is_public":false}`, `{"error":{"code":"validation_failed","message":"Beberapa field tidak valid.",
		"details":{"fields":{"is_public":"note pada highlight mengikuti visibilitas highlight"}}}}`)
	a.want(200, "PATCH", "/highlights/1", `{"is_public":false}`, highlightJSON(45, "blue", false, note("Lihat bab 5", false, t1), t0, t1))

	// Without the note, the highlight stays; without the highlight, the note goes.
	a.want(204, "DELETE", "/notes/1", "", "")
	a.want(200, "GET", "/highlights/1", "", highlightJSON(45, "blue", false, "null", t0, t1))
	id := a.create(budi, "/notes", `{"book_id":1,"highlight_id":1,"body":"lagi"}`)
	a.want(204, "DELETE", "/highlights/1", "", "")
	a.want(404, "GET", "/highlights/1", "", notFound)
	a.want(404, "GET", fmt.Sprintf("/notes/%d", id), "", notFound)
}

func TestPageNote(t *testing.T) {
	a := newAPI(t)
	note := func(body string, public bool, updated string) string {
		return fmt.Sprintf(`{"id":1,"book_id":1,"highlight_id":null,"page":15,"body":%q,"is_public":%v,"created_at":%q,"updated_at":%q}`, body, public, t0, updated)
	}
	const body = " List<String> a < b [x](#bab)\r\n" // stored as sent
	a.want(201, "POST", "/notes", fmt.Sprintf(`{"book_id":1,"page":15,"body":%q}`, body), note(body, false, t0))
	a.now = a.now.Add(5 * time.Minute)
	a.want(200, "PATCH", "/notes/1", `{"is_public":true}`, note(body, true, t1))
	a.want(200, "PATCH", "/notes/1", `{"body":"baru"}`, note("baru", true, t1))
	a.want(204, "DELETE", "/notes/1", "", "")
	a.create(budi, "/notes", `{"book_id":1,"page":15,"body":"a","is_public":true}`)
	a.create(budi, "/notes", `{"book_id":1,"page":15,"body":"a"}`) // a page may have many
}

func TestFullTextIndexFollows(t *testing.T) {
	a := newAPI(t)
	found := func(table, word string) int {
		return a.count("SELECT count(*) FROM "+table+" WHERE "+table+" MATCH ?", word)
	}
	a.create(budi, "/highlights", newHighlight+`}`)
	a.create(budi, "/notes", `{"book_id":1,"highlight_id":1,"body":"pertama"}`)
	a.want(200, "PATCH", "/highlights/1", `{"color":"red"}`, highlightJSON(45, "red", false,
		fmt.Sprintf(`{"id":1,"book_id":1,"highlight_id":1,"page":45,"body":"pertama","is_public":false,"created_at":%q,"updated_at":%q}`, t0, t0), t0, t0))
	if found("highlights_fts", "ketergantungan") != 1 || found("notes_fts", "pertama") != 1 {
		t.Error("new text not found")
	}
	a.do(budi, "PATCH", "/notes/1", `{"body":"kedua"}`)
	if found("notes_fts", "pertama") != 0 || found("notes_fts", "kedua") != 1 {
		t.Error("the index has the old body")
	}
	a.do(budi, "DELETE", "/highlights/1", "")
	if found("highlights_fts", "ketergantungan") != 0 || found("notes_fts", "kedua") != 0 {
		t.Error("deleted text found")
	}
}

// Texts from PDFs can contain anything.
func TestStrangeText(t *testing.T) {
	a := newAPI(t)
	for _, text := range []string{"a\x00b", "\uFFFD", "\u202Eabc", "😀 é", `"'; DROP TABLE notes; --`, "<!-- agam:note {} -->"} {
		q, _ := json.Marshal(text)
		for _, path := range []string{"/highlights", "/notes"} {
			id := a.create(budi, path, fmt.Sprintf(`{"book_id":1,"page":1,%s}`, map[string]string{
				"/highlights": `"rects":[[0,0,1,1]],"quote":` + string(q), "/notes": `"body":` + string(q),
			}[path]))
			var got struct{ Quote, Body string }
			rec := a.do(budi, "GET", fmt.Sprintf("%s/%d", path, id), "")
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.Quote+got.Body != text {
				t.Errorf("%s: sent %q, got %q, %v", path, text, got.Quote+got.Body, err)
			}
			if rec := a.do(budi, "DELETE", fmt.Sprintf("%s/%d", path, id), ""); rec.Code != 204 {
				t.Errorf("delete %q: %d", text, rec.Code)
			}
		}
	}
}

func TestInvalid(t *testing.T) {
	a := newAPI(t)
	a.create(budi, "/highlights", newHighlight+`}`)
	a.create(budi, "/notes", `{"book_id":1,"page":1,"body":"x"}`)
	a.create(budi, "/bookmarks", `{"book_id":1,"page":1}`)
	long := func(n int) string { return strings.Repeat("é", n) }
	highlight := func(rects string) string { return `{"book_id":1,"page":1,"quote":"q","rects":` + rects + `}` }
	note := func(body string) string { return fmt.Sprintf(`{"book_id":1,"page":1,"body":%q}`, body) }
	for _, tt := range []struct{ request, body, want string }{
		{"POST /bookmarks", `{}`, `"book_id":"wajib diisi","page":"wajib diisi"`},
		{"POST /bookmarks", `{"book_id":1,"page":433}`, `"page":"harus antara 1 dan 432"`},
		{"POST /bookmarks", `{"book_id":0,"page":0}`, `"book_id":"harus minimal 1","page":"harus minimal 1"`},
		{"POST /bookmarks", `{"book_id":1,"page":1,"label":"` + long(201) + `"}`, `"label"`},
		{"PATCH /bookmarks/1", `{}`, `"label"`},
		{"PATCH /bookmarks/1", `{"label":null}`, `"label"`},
		{"PATCH /bookmarks/1", `{"page":2}`, `"page":"field tidak dikenal"`},

		{"POST /highlights", `{}`, `"quote":"wajib diisi","rects":"wajib diisi"`},
		{"POST /highlights", `{"book_id":1,"page":433,"quote":"q","rects":[[0,0,1,1]]}`, `"page"`},
		{"POST /highlights", `{"book_id":1,"page":1,"quote":" \n ","rects":[[0,0,1,1]]}`, `"quote"`},
		{"POST /highlights", `{"book_id":1,"page":1,"quote":"` + long(10_001) + `","rects":[[0,0,1,1]]}`, `"quote"`},
		{"POST /highlights", `{"book_id":1,"page":1,"quote":"q","rects":[[0,0,1,1]],"color":"pink"}`, `"color"`},
		{"POST /highlights", `{"book_id":1,"page":1,"quote":"q","rects":[[0,0,1,1]],"is_public":null}`, `"is_public"`},
		{"POST /highlights", highlight(`[[0.5,0,0.6,1]]`), `"reason_code":"invalid_rects"`},
		{"PATCH /highlights/1", `{}`, `"color"`},
		{"PATCH /highlights/1", `{"color":"Yellow"}`, `"color"`},
		{"PATCH /highlights/1", `{"quote":"x"}`, `"quote":"field tidak dikenal"`},

		{"POST /notes", `{"book_id":1,"body":"x"}`, `"page":"wajib diisi"`},
		{"POST /notes", `{"book_id":1,"page":433,"body":"x"}`, `"page"`},
		{"POST /notes", note("\r\n\t"), `"body":"wajib diisi"`},
		{"POST /notes", note(long(10_001)), `"body"`},
		{"POST /notes", note("[klik](javascript:alert(1))"), `"reason_code":"unsafe_content"`},
		{"POST /notes", note("![x]( </foo>)"), `"reason_code":"unsafe_content"`},
		{"POST /notes", `{"book_id":1,"highlight_id":0,"body":"x"}`, `"highlight_id"`},
		{"POST /notes", `{"book_id":1,"highlight_id":1,"page":44,"body":"x"}`, `"page":"harus sama dengan halaman highlight (45)"`},
		{"POST /notes", `{"book_id":1,"highlight_id":1,"is_public":false,"body":"x"}`, `"is_public"`},
		{"PATCH /notes/1", `{}`, `"body"`},
		{"PATCH /notes/1", `{"body":"","is_public":true}`, `"body"`},
		{"PATCH /notes/1", `{"body":"[x](//evil)"}`, `"reason_code":"unsafe_content"`},
	} {
		method, path, _ := strings.Cut(tt.request, " ")
		rec := a.do(budi, method, path, tt.body)
		if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"validation_failed"`) || !strings.Contains(rec.Body.String(), tt.want) {
			t.Errorf("%s %.100s: %d %s, want 422 with %s", tt.request, tt.body, rec.Code, rec.Body, tt.want)
		}
	}
	if n := a.count("SELECT (SELECT count(*) FROM bookmarks) + (SELECT count(*) FROM highlights) + (SELECT count(*) FROM notes)"); n != 3 {
		t.Errorf("%d annotations, want the 3 valid ones", n)
	}
	// The limits themselves are fine, also when every character is escaped.
	escaped := strings.Repeat(`\ud83d\ude00`, 10_000)
	rects := "[" + strings.Repeat("[0.12345678901234567,0.12345678901234567,0.12345678901234567,0.12345678901234567],", 199) + "[0,0,1,1]]"
	a.create(budi, "/highlights", `{"book_id":1,"page":432,"quote":"`+escaped+`","rects":`+rects+`}`)
	a.create(budi, "/notes", `{"book_id":1,"page":432,"body":"`+escaped+`"}`)
	a.create(budi, "/bookmarks", `{"book_id":1,"page":432,"label":"`+long(200)+`"}`)
}

// The API and the import must accept the same rects and note bodies.
func TestSameRulesAsImport(t *testing.T) {
	const sha = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
	many := func(n int) string { return "[" + strings.Repeat("[0,0,1,1],", n-1) + "[0,0,1,1]]" }
	for _, rects := range []string{
		`[[0.12,0.34,0.7,0.02]]`, `[[0,0,1,1],[1,1,0,0]]`, `[[0.5,0,0.5000009,1]]`, `[[0.5,0,0.500002,1]]`, `[[0,0.5,1,0.500002]]`,
		`[[-0,0,1,1]]`, `[[0,0,0,0]]`, `[[1e-300,5e-324,1e0,0.1E1]]`, `[[0,0,1e400,1]]`, `[[0,0,1.0000000001,1]]`, `[[-1e-9,0,1,1]]`,
		`[]`, `[[]]`, `[[0,0,1]]`, `[[0,0,1,1,1]]`, `[[0,0,1,null]]`, `[null]`, `null`, `{}`, `[{"x":0}]`, `[0,0,1,1]`, `"x"`, `[["0",0,1,1]]`, `[[0,0,1,true]]`,
		many(200), many(201),
	} {
		var c checker
		got := c.rects(json.RawMessage(rects))
		file, err := mdcodec.Decode([]byte("---\nagam_annotations: 1\nbook_sha256: " + sha + "\n---\n\n> q\n" +
			`<!-- agam:highlight {"page":1,"color":"red","rects":` + rects + "} -->\n"))
		if err != nil {
			t.Fatal(err)
		}
		if (got != nil) != (len(file.Items) == 1) {
			t.Errorf("rects %.60s: API %v, import %v", rects, c.fields, file.Errors)
			continue
		}
		if got == nil {
			continue
		}
		imported, _ := json.Marshal(file.Items[0].Annotation.(mdcodec.Highlight).Rects)
		if string(imported) != string(got) {
			t.Errorf("rects %.60s: API %s, import %s", rects, got, imported)
		}
	}

	for _, body := range []string{
		"x", " x\r\ny ", "# a\n\\# b", "> q\n<!-- agam:note {} -->", "[a](<https://x.id>)", "[a](\r\nhttps://x.id)", "[a](mailto:b)", "a\x00", "\u00a0", "\u200b",
		"[a](foo)", "[a](", "f[i](x)", "[a]( \u00a0javascript:x)", "&lt;b&gt;", strings.Repeat("&", 10_000), "\n" + strings.Repeat("x", 9_999),
	} {
		var c checker
		c.body(&body)
		data, err := mdcodec.Encode(mdcodec.Meta{BookSHA256: sha}, nil, nil, []mdcodec.PageNote{{Page: 1, Body: body}})
		if err != nil {
			t.Fatal(err)
		}
		file, err := mdcodec.Decode(data)
		if err != nil {
			t.Fatal(err)
		}
		if (c.err() == nil) != (len(file.Items) == 1) {
			t.Errorf("body %.40q: API %v, import %v", body, c.fields, file.Errors)
		}

		// The same text as a quote, and as the label of a bookmark.
		var quote, label checker
		quote.text("quote", &body)
		stored := label.label(body)
		data, err = mdcodec.Encode(mdcodec.Meta{BookSHA256: sha},
			[]mdcodec.Bookmark{{Page: 1, Label: stored}},
			[]mdcodec.Highlight{{Page: 1, Color: "red", Quote: body, Rects: []mdcodec.Rect{{0, 0, 1, 1}}}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if file, err = mdcodec.Decode(data); err != nil {
			t.Fatal(err)
		}
		var quotes, labels int
		for _, item := range file.Items {
			switch x := item.Annotation.(type) {
			case mdcodec.Highlight:
				quotes++
			case mdcodec.Bookmark:
				labels++
				if x.Label != stored {
					t.Errorf("label %.40q: imported as %.40q", stored, x.Label)
				}
			}
		}
		if (quote.err() == nil) != (quotes == 1) || (label.err() == nil && labels != 1) {
			t.Errorf("text %.40q: quote %v, label %v, import has %d and %d: %v", body, quote.fields, label.fields, quotes, labels, file.Errors)
		}
	}
}

func TestOtherUsersAnnotations(t *testing.T) {
	a := newAPI(t)
	private := a.create(siti, "/highlights", newHighlight+`}`)
	public := a.create(siti, "/highlights", newHighlight+`,"is_public":true}`)
	privateHN := a.create(siti, "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":"rahasia"}`, private))
	publicHN := a.create(siti, "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":"umum"}`, public))
	privateNote := a.create(siti, "/notes", `{"book_id":1,"page":1,"body":"rahasia"}`)
	publicNote := a.create(siti, "/notes", `{"book_id":1,"page":1,"body":"umum","is_public":true}`)
	bookmark := a.create(siti, "/bookmarks", `{"book_id":1,"page":1}`)
	const missing = 9999

	for _, tt := range []struct {
		path   string
		id     int64
		change string
		status int // of PATCH and DELETE
	}{
		{"/highlights", private, `{"color":"red"}`, 404}, {"/highlights", public, `{"color":"red"}`, 403}, {"/highlights", missing, `{"color":"red"}`, 404},
		{"/notes", privateHN, `{"body":"x"}`, 404}, {"/notes", publicHN, `{"body":"x"}`, 403},
		{"/notes", privateHN, `{"is_public":true}`, 404}, {"/notes", publicHN, `{"is_public":true}`, 403},
		{"/notes", privateNote, `{"body":"x"}`, 404}, {"/notes", publicNote, `{"body":"x"}`, 403}, {"/notes", missing, `{"body":"x"}`, 404},
		{"/bookmarks", bookmark, `{"label":"x"}`, 404}, {"/bookmarks", missing, `{"label":"x"}`, 404},
	} {
		path := fmt.Sprintf("%s/%d", tt.path, tt.id)
		for method, status := range map[string]int{"GET": 404, "PATCH": tt.status, "DELETE": tt.status} {
			body := ""
			if method == "PATCH" {
				body = tt.change
			}
			rec := a.do(budi, method, path, body)
			if rec.Code != status || strings.Contains(rec.Body.String(), "rahasia") {
				t.Errorf("%s %s: %d %s, want %d", method, path, rec.Code, rec.Body, status)
			}
			// Private and missing ones cannot be told apart.
			if status == 404 && strings.TrimSpace(rec.Body.String()) != notFound {
				t.Errorf("%s %s: %s", method, path, rec.Body)
			}
		}
	}
	// A note on the highlight of another user.
	for id, status := range map[int64]int{private: 404, public: 403, missing: 404} {
		if rec := a.do(budi, "POST", "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"page":3,"body":"x"}`, id)); rec.Code != status {
			t.Errorf("note on highlight %d: %d %s, want %d", id, rec.Code, rec.Body, status)
		}
	}
	a.want(200, "GET", "/books/1/annotations", "", `{"book_id":1,"bookmarks":[],"highlights":[],"page_notes":[]}`)
	if n := a.count(`SELECT (SELECT count(*) FROM highlights WHERE color = 'yellow') + (SELECT count(*) FROM notes WHERE body IN ('umum', 'rahasia'))
		+ (SELECT count(*) FROM bookmarks WHERE label = '')`); n != 7 {
		t.Errorf("%d annotations unchanged, want 7", n)
	}
}

func TestNotFoundAndLogin(t *testing.T) {
	a := newAPI(t)
	hl := a.create(budi, "/highlights", newHighlight+`}`)
	for _, tt := range []struct{ request, body string }{
		{"GET /books/9/annotations", ""}, {"GET /books/x/annotations", ""}, {"GET /books/9/annotations/public", ""}, {"GET /books/x/annotations/public", ""}, {"GET /highlights/0", ""}, {"GET /notes/99999999999999999999", ""},
		{"DELETE /highlights/x", ""}, {"DELETE /notes/x", ""}, {"DELETE /bookmarks/-1", ""},
		{"PATCH /highlights/x", `{}`}, {"PATCH /notes/x", `{}`}, {"PATCH /bookmarks/x", `{}`}, {"GET /bookmarks/x", ""},
		{"POST /bookmarks", `{"book_id":9,"page":1}`},
		{"POST /highlights", `{"book_id":9,"page":1,"quote":"q","rects":[[0,0,1,1]]}`},
		{"POST /notes", `{"book_id":9,"page":1,"body":"x"}`},
		{"POST /notes", fmt.Sprintf(`{"book_id":2,"highlight_id":%d,"body":"x"}`, hl)}, // in another book
	} {
		method, path, _ := strings.Cut(tt.request, " ")
		if rec := a.do(budi, method, path, tt.body); rec.Code != 404 {
			t.Errorf("%s %s: %d %s", tt.request, tt.body, rec.Code, rec.Body)
		}
		if rec := a.do(0, method, path, tt.body); rec.Code != 401 {
			t.Errorf("%s without login: %d", tt.request, rec.Code)
		}
	}
}

// The user was deleted after the request had been authenticated.
func TestUserDeletedMeanwhile(t *testing.T) {
	a := newAPI(t)
	for _, tt := range []struct{ request, body string }{
		{"POST /bookmarks", `{"book_id":1,"page":1}`},
		{"POST /highlights", newHighlight + `}`},
		{"POST /notes", `{"book_id":1,"page":1,"body":"x"}`},
		{"PATCH /notes/1", `{"body":"x"}`},
		{"DELETE /notes/1", ""},
	} {
		method, path, _ := strings.Cut(tt.request, " ")
		if rec := a.do(99, method, path, tt.body); rec.Code != 401 || !strings.Contains(rec.Body.String(), `"unauthorized"`) {
			t.Errorf("%s: %d %s, want 401", tt.request, rec.Code, rec.Body)
		}
	}
}

func TestBookWithoutPages(t *testing.T) {
	a := newAPI(t)
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE books SET page_count = 0")
		return err
	})
	a.want(422, "POST", "/bookmarks", `{"book_id":1,"page":1}`, `{"error":{"code":"validation_failed","message":"Beberapa field tidak valid.",
		"details":{"fields":{"page":"buku ini tidak memiliki halaman"}}}}`)
}

func TestParallelCreates(t *testing.T) {
	a := newAPI(t)
	a.create(budi, "/highlights", newHighlight+`}`)
	var mu sync.Mutex
	codes := map[string]map[int]int{"/notes": {}, "/bookmarks": {}}
	var wg sync.WaitGroup
	for path, body := range map[string]string{"/notes": `{"book_id":1,"highlight_id":1,"body":"x"}`, "/bookmarks": `{"book_id":1,"page":1}`} {
		for range 10 {
			wg.Go(func() {
				rec := a.do(budi, "POST", path, body)
				mu.Lock()
				defer mu.Unlock()
				codes[path][rec.Code]++
			})
		}
	}
	wg.Wait()
	if want := map[string]map[int]int{"/notes": {201: 1, 409: 9}, "/bookmarks": {201: 1, 200: 9}}; !reflect.DeepEqual(codes, want) {
		t.Errorf("status codes %v, want %v", codes, want)
	}
}

func TestBookAnnotationsOrder(t *testing.T) {
	a := newAPI(t)
	for _, page := range []int{30, 10, 20, 10} {
		a.create(budi, "/highlights", fmt.Sprintf(`{"book_id":1,"page":%d,"quote":"q","rects":[[0,0,1,1]]}`, page))
		a.create(budi, "/notes", fmt.Sprintf(`{"book_id":1,"page":%d,"body":"b"}`, page))
		if page != 10 {
			a.create(budi, "/bookmarks", fmt.Sprintf(`{"book_id":1,"page":%d}`, page))
		}
		a.now = a.now.Add(-time.Minute) // later ids are older
	}
	a.create(budi, "/notes", `{"book_id":1,"highlight_id":2,"body":"on a highlight"}`)
	a.create(budi, "/highlights", `{"book_id":2,"page":1,"quote":"other book","rects":[[0,0,1,1]]}`)

	var got bookAnnotations
	if err := json.Unmarshal(a.do(budi, "GET", "/books/1/annotations", "").Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	var ids [3][]int64
	for _, b := range got.Bookmarks {
		ids[0] = append(ids[0], b.ID)
	}
	for _, h := range got.Highlights {
		ids[1] = append(ids[1], h.ID)
		if (h.Note != nil) != (h.ID == 2) {
			t.Errorf("highlight %d: note %v", h.ID, h.Note)
		}
	}
	for _, n := range got.PageNotes {
		ids[2] = append(ids[2], n.ID)
	}
	if want := [3][]int64{{2, 1}, {4, 2, 3, 1}, {4, 2, 3, 1}}; !reflect.DeepEqual(ids, want) {
		t.Errorf("ids %v, want %v", ids, want)
	}
}

// PRD: loading 1,000 annotations takes less than 100 ms, the user's own as well
// as the public ones of others. 9 other users have as many in the same book, and
// those of one of them are public. The race detector makes SQLite many times slower, so
// with it there is 1 other user and a higher limit.
func TestLoadIsFast(t *testing.T) {
	a := newAPI(t)
	users, limit := int64(10), 100*time.Millisecond
	if raceEnabled {
		users, limit = 2, time.Second
	}
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		quote := strings.Repeat("Arsitektur yang baik membuat sistem mudah dipahami. ", 4)
		rects := json.RawMessage(`[[0.1,0.52,0.78,0.018],[0.1,0.545,0.78,0.018],[0.1,0.57,0.41,0.018]]`)
		for user := int64(1); user <= users; user++ {
			if user > 3 {
				if _, err := tx.ExecContext(ctx, "INSERT INTO users (id, email, password_hash) VALUES (?1, ?1, '')", user); err != nil {
					return err
				}
			}
			for i := range int64(500) {
				id, err := insertHighlight(ctx, tx, Highlight{UserID: user, BookID: 1, Page: i%432 + 1, Color: "yellow", Quote: quote, Rects: rects, IsPublic: user == siti}, a.now)
				if err != nil {
					return err
				}
				n := Note{UserID: user, BookID: 1, Page: i%432 + 1, Body: quote, IsPublic: user == siti}
				if i%2 == 0 {
					n.HighlightID = &id
				}
				if _, err := insertNote(ctx, tx, n, a.now); err != nil {
					return err
				}
			}
		}
		return nil
	})
	for _, path := range []string{"/books/1/annotations", publicPath} {
		fastest := time.Hour
		for range 5 {
			start := time.Now()
			rec := a.do(budi, "GET", path, "")
			fastest = min(fastest, time.Since(start))
			if n := strings.Count(rec.Body.String(), `"updated_at"`); rec.Code != 200 || n != 1000 {
				t.Fatalf("%s: status %d, %d annotations", path, rec.Code, n)
			}
		}
		t.Logf("%s: 1,000 annotations in %s", path, fastest)
		if fastest > limit {
			t.Errorf("%s took %s, want less than %s", path, fastest, limit)
		}
	}
}

func TestDatabaseError(t *testing.T) {
	a := newAPI(t)
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "ALTER TABLE bookmarks RENAME TO gone")
		return err
	})
	for _, request := range []string{"GET /bookmarks/1", "DELETE /bookmarks/1", "GET /books/1/annotations"} {
		method, path, _ := strings.Cut(request, " ")
		if rec := a.do(budi, method, path, ""); rec.Code != 500 || strings.Contains(rec.Body.String(), "no such table") {
			t.Errorf("%s: %d %s", request, rec.Code, rec.Body)
		}
	}
}
