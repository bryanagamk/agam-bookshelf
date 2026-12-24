package annotation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.yaml.in/yaml/v3"

	"github.com/bryanagamk/agam-bookshelf/internal/annotation/mdcodec"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

const (
	sampleSHA  = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
	samples    = "../../testdata/annotations/"
	importPath = "/annotations/import"
	front      = "---\nagam_annotations: 1\nbook_sha256: " + sampleSHA + "\n---\n"
)

// newSampleAPI is newAPI in which book 1 is the book of the samples.
func newSampleAPI(t *testing.T) *api {
	t.Helper()
	a := newAPI(t)
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		return db.BooksFTS.Update(ctx, tx, 1, func() error {
			_, err := tx.ExecContext(ctx, "UPDATE books SET title = 'Clean Architecture', cover_key = 'c', file_sha256 = ? WHERE id = 1", sampleSHA)
			return err
		})
	})
	return a
}

func (a *api) exec(stmt string) {
	a.Helper()
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, stmt)
		return err
	})
}

// example returns the value of an example of the API contract, as JSON is
// decoded. Its cover URL is replaced by that of the test book.
func example(t *testing.T, name string) any {
	t.Helper()
	data, err := os.ReadFile("../../api/components/examples/annotations.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var examples map[string]struct{ Value any }
	if err := yaml.Unmarshal(data, &examples); err != nil {
		t.Fatal(err)
	}
	value, err := json.Marshal(examples[name].Value)
	if err != nil || string(value) == "null" {
		t.Fatalf("example %s: %s, %v", name, value, err)
	}
	return decode[any](t, []byte(strings.NewReplacer(
		"/api/books/1/cover?v=20261205070000", *catalog.CoverURL(1, "c"),
		`"book_sha256":0`, `"book_sha256":"`+strings.Repeat("0", 64)+`"`, // 64 digits, which YAML reads as a number
	).Replace(string(value))))
}

func decode[T any](t *testing.T, data []byte) (v T) {
	t.Helper()
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatalf("%v in %.300s", err, data)
	}
	return v
}

func (a *api) post(user int, query, contentType string, body io.Reader) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", importPath+query, body)
	r.Header.Set("Test-User", fmt.Sprint(user))
	r.Header.Set("Content-Type", contentType)
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

// send imports a file, after a pause because of the rate limit.
func (a *api) send(user int, query, file string) *httptest.ResponseRecorder {
	a.now = a.now.Add(time.Hour)
	return a.post(user, query, "text/markdown", strings.NewReader(file))
}

// imports a file for real, after a dry run that must give the same report and
// store nothing.
func (a *api) imports(user int, file string) importReport {
	a.Helper()
	before := a.total()
	dry := a.send(user, "?dry_run=true", file)
	if after := a.total(); after != before {
		a.Errorf("the dry run stored %d annotations", after-before)
	}
	rec := a.send(user, "", file)
	if rec.Code != 200 {
		a.Fatalf("import: %d %s", rec.Code, rec.Body)
	}
	want, got := decode[importReport](a.T, dry.Body.Bytes()), decode[importReport](a.T, rec.Body.Bytes())
	if !want.DryRun || got.DryRun {
		a.Errorf("dry_run is %v and %v", want.DryRun, got.DryRun)
	}
	want.DryRun = false
	if !reflect.DeepEqual(got, want) {
		a.Errorf("dry run %+v\nimport %+v", want, got)
	}
	return got
}

func (a *api) total() int {
	a.Helper()
	return a.count(`SELECT (SELECT count(*) FROM bookmarks) + (SELECT count(*) FROM highlights) + (SELECT count(*) FROM notes WHERE highlight_id IS NULL)`)
}

func sample(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(samples + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestImportMatchesContract(t *testing.T) {
	a := newSampleAPI(t)
	want := func(rec *httptest.ResponseRecorder, status int, name string) {
		t.Helper()
		if got := decode[any](t, rec.Body.Bytes()); rec.Code != status || !reflect.DeepEqual(got, example(t, name)) {
			t.Errorf("%s: %d\n got %v\nwant %v", name, rec.Code, got, example(t, name))
		}
	}
	basic := sample(t, "valid-basic.md")
	want(a.send(siti, "?dry_run=true", basic), 200, "ImportReportValidBasicDryRun")
	if n := a.total(); n != 0 {
		t.Errorf("the dry run stored %d annotations", n)
	}
	a.send(siti, "?dry_run=false", basic)
	want(a.send(siti, "", basic), 200, "ImportReportValidBasicReimport")
	want(a.send(budi, "", sample(t, "mixed-invalid.md")), 200, "ImportReportMixedInvalid")

	want(a.send(siti, "", sample(t, "wrong-version.md")), 422, "ErrorImportWrongVersion")
	want(a.send(siti, "", "# Catatan"), 422, "ErrorImportInvalidFormat")
	want(a.send(siti, "", strings.ReplaceAll(basic, sampleSHA, strings.Repeat("0", 64))), 422, "ErrorImportShaMismatch")
	want(a.send(siti, "", basic+strings.Repeat("x", mdcodec.MaxBytes)), 413, "ErrorImportTooLarge")
}

// testdata/annotations/README.md, §3
func TestImportSamples(t *testing.T) {
	a := newSampleAPI(t)
	for _, tt := range []struct {
		user    int
		file    string
		summary importSummary
	}{
		{budi, "valid-edited-by-human.md", importSummary{5, 5, 0, 0}},
		{siti, "valid-basic.md", importSummary{8, 8, 0, 0}},
		{siti, "valid-edited-by-human.md", importSummary{5, 1, 4, 0}},
		{admin, "malicious.md", importSummary{11, 2, 0, 9}},
		{admin, "mixed-invalid.md", importSummary{17, 4, 1, 12}},
		{admin, "mixed-invalid.md", importSummary{17, 0, 5, 12}},
	} {
		if got := a.imports(tt.user, sample(t, tt.file)); got.Summary != tt.summary || len(got.Items) != tt.summary.Total {
			t.Errorf("%s: %+v with %d items, want %+v", tt.file, got.Summary, len(got.Items), tt.summary)
		}
	}
	// Only the importer has them, and nobody else sees them.
	if n := a.count("SELECT (SELECT count(*) FROM highlights WHERE is_public) + (SELECT count(*) FROM notes WHERE is_public)"); n != 0 {
		t.Errorf("%d public annotations", n)
	}
	if n := a.count("SELECT (SELECT count(*) FROM bookmarks WHERE user_id = 1) + (SELECT count(*) FROM highlights WHERE user_id = 1) + (SELECT count(*) FROM notes WHERE user_id = 1 AND highlight_id IS NULL)"); n != 5 {
		t.Errorf("budi has %d annotations, want 5", n)
	}
}

// What one user exports, another one gets with an import: the same annotations
// in the same places, only private and with other ids.
func TestExportAndImport(t *testing.T) {
	a := newSampleAPI(t)
	texts := []string{
		"biasa", " \r\n spasi\r\nCRLF \n", "# judul\n\\# dua\n> kutipan", "<b>&lt;</b> & \"'", "**Note:** x\n\n**Note:** y", "a\x00b \u2028 é e\u0301 😀",
		"<!-- agam:note {\"page\":1} -->", "[a](<https://x.id>) [b](#c)", strings.Repeat("&", 10_000), "---\nagam_annotations: 1\n---",
	}
	quote := func(s string) string { return string(must(json.Marshal(s))) }
	for i, text := range texts {
		page := 40 - 3*i
		id := a.create(budi, "/highlights", fmt.Sprintf(`{"book_id":1,"page":%d,"color":"green","quote":%s,"rects":[[0.1,0.%d,0.12345678901234567,1e-7],[-0,0,1,1]],"is_public":true}`,
			page, quote(text), i+1))
		if i%2 == 0 {
			a.create(budi, "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":%s}`, id, quote(text)))
		}
		a.create(budi, "/notes", fmt.Sprintf(`{"book_id":1,"page":%d,"body":%s,"is_public":true}`, page, quote(text)))
		a.now = a.now.Add(time.Minute)
	}
	for i, label := range []string{"", "Mulai bab 3", "- Halaman 3 — <x>", "Halaman 7", strings.Repeat("😀", 200)} {
		a.create(budi, "/bookmarks", fmt.Sprintf(`{"book_id":1,"page":%d,"label":%s}`, 9-i, quote(label)))
	}
	a.create(budi, "/notes", `{"book_id":2,"page":1,"body":"buku lain"}`)
	a.create(siti, "/notes", `{"book_id":2,"page":1,"body":"tetap ada","is_public":true}`)

	file := a.do(budi, "GET", "/books/1/annotations/export", "").Body.String()
	want := importSummary{Total: 25, Added: 25}
	if got := a.imports(siti, file).Summary; got != want {
		t.Fatalf("import: %+v, want %+v", got, want)
	}
	want = importSummary{Total: 25, Skipped: 25}
	for _, user := range []int{siti, budi} { // twice, and into the account it came from
		if got := a.imports(user, file).Summary; got != want {
			t.Errorf("user %d again: %+v, want %+v", user, got, want)
		}
	}

	// Compare without what may differ. Siti has the text as it is normalised.
	load := func(user int) string {
		b := decode[bookAnnotations](t, a.do(user, "GET", "/books/1/annotations", "").Body.Bytes())
		for i := range b.Bookmarks {
			b.Bookmarks[i].ID, b.Bookmarks[i].CreatedAt = 0, time.Time{}
		}
		clean := func(n *Note) {
			if user != budi && n.IsPublic {
				t.Errorf("public note %+v", n)
			}
			n.ID, n.HighlightID, n.IsPublic, n.CreatedAt, n.UpdatedAt = 0, nil, false, time.Time{}, time.Time{}
			n.Body = mdcodec.NormalizeText(n.Body)
		}
		for i := range b.Highlights {
			h := &b.Highlights[i]
			if user != budi && h.IsPublic {
				t.Errorf("public highlight %+v", h)
			}
			h.ID, h.IsPublic, h.CreatedAt, h.UpdatedAt = 0, false, time.Time{}, time.Time{}
			h.Quote = mdcodec.NormalizeText(h.Quote)
			if h.Note != nil {
				clean(h.Note)
			}
		}
		for i := range b.PageNotes {
			clean(&b.PageNotes[i])
		}
		return string(must(json.Marshal(b)))
	}
	if got, want := load(siti), load(budi); got != want {
		t.Errorf("after the import:\n got %s\nwant %s", got, want)
	}
	// And the export of the copy is the same file.
	items := func(file string) string { _, s, _ := strings.Cut(file, "\n---\n"); return s }
	if again := a.do(siti, "GET", "/books/1/annotations/export", "").Body.String(); items(again) != items(file) {
		t.Errorf("the copy is exported as\n%s\nwant\n%s", again, file)
	}
	if n := a.count("SELECT count(*) FROM notes WHERE user_id = 2 AND book_id = 2 AND is_public"); n != 1 {
		t.Error("the import changed another book")
	}
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func TestExport(t *testing.T) {
	a := newSampleAPI(t)
	a.create(budi, "/highlights", `{"book_id":1,"page":12,"rects":[[0.12,0.34,0.70,0.02]],"quote":"Arsitektur yang baik membuat sistem mudah dipahami dan dikembangkan."}`)
	a.create(budi, "/notes", `{"book_id":1,"highlight_id":1,"body":"Bandingkan dengan bab 5."}`)
	a.create(budi, "/notes", `{"book_id":1,"page":15,"body":"Catatan halaman tanpa highlight."}`)
	a.create(budi, "/highlights", `{"book_id":1,"page":45,"color":"green","rects":[[0.1,0.52,0.78,0.018],[0.1,0.545,0.41,0.018]],
		"quote":"Ketergantungan kode sumber harus mengarah ke dalam,\nmenuju kebijakan tingkat tinggi."}`)
	a.create(budi, "/bookmarks", `{"book_id":1,"page":88}`)
	a.create(budi, "/bookmarks", `{"book_id":1,"page":20,"label":"Mulai bab 3"}`)
	a.create(siti, "/notes", `{"book_id":1,"page":15,"body":"publik","is_public":true}`)

	rec := a.do(budi, "GET", "/books/1/annotations/export", "")
	if want := example(t, "ExportBudiCleanArchitecture"); rec.Code != 200 || rec.Body.String() != want {
		t.Errorf("%d\n%s\nwant\n%s", rec.Code, rec.Body, want)
	}
	for name, want := range map[string]string{
		"Content-Type":        "text/markdown; charset=utf-8",
		"Content-Disposition": `attachment; filename="clean-architecture-anotasi.md"`,
		"Cache-Control":       "no-store",
	} {
		if got := rec.Header().Get(name); got != want {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
	// Without annotations it is still a valid file.
	if got := a.imports(admin, a.do(admin, "GET", "/books/1/annotations/export", "").Body.String()); got.Summary != (importSummary{}) || got.Items == nil {
		t.Errorf("empty export: %+v", got)
	}
}

func TestExportFileName(t *testing.T) {
	for _, test := range []struct{ title, ascii, full string }{
		{"Clean Architecture", "clean-architecture-anotasi.md", ""},
		{" Élan: \"C++\" & /etc/../x\r\n", "elan-c-etc-x-anotasi.md", ""},
		{strings.Repeat("ab ", 100), strings.Repeat("ab-", 26) + "ab-anotasi.md", ""},
		{"日本語", "buku-7-anotasi.md", "日本語-anotasi.md"},
		{"Война и мир", "buku-7-anotasi.md", "война-и-мир-anotasi.md"},
		{"हिन्दी", "buku-7-anotasi.md", "हिन्दी-anotasi.md"},
		{"雪 2/..\r\n\u202e\";x", "2-x-buku-7-anotasi.md", "雪-2-x-anotasi.md"},
		{"Søren", "s-ren-buku-7-anotasi.md", "søren-anotasi.md"},
		{strings.Repeat("雪", 100), "buku-7-anotasi.md", strings.Repeat("雪", 27) + "-anotasi.md"},
		{"?!", "buku-7-anotasi.md", ""},
		{"", "buku-7-anotasi.md", ""},
	} {
		got := contentDisposition(test.title, 7)
		want := `attachment; filename="` + test.ascii + `"`
		if test.full != "" {
			want += "; filename*=UTF-8''"
		}
		if got != want && (test.full == "" || !strings.HasPrefix(got, want)) {
			t.Errorf("%q: %s, want %s", test.title, got, want)
		}
		if test.full == "" {
			continue
		}
		// The package mime decodes filename* and returns it as filename.
		_, ext, _ := strings.Cut(got, "; filename*=")
		if _, params, err := mime.ParseMediaType("attachment; filename*=" + ext); err != nil || params["filename"] != test.full {
			t.Errorf("%q: %s decodes to %q (%v), want %q", test.title, got, params["filename"], err, test.full)
		}
	}
	if contentDisposition("日本語", 1) == contentDisposition("日本語", 2) {
		t.Error("two books have the same name")
	}
}

// failingReader fails the test if it is read.
type failingReader struct{ t *testing.T }

func (r failingReader) Read([]byte) (int, error) {
	r.t.Error("the body was read")
	return 0, io.EOF
}

func TestImportRefused(t *testing.T) {
	a := newSampleAPI(t)
	valid := front + "<!-- agam:note {\"page\":1} -->\nx\n"
	for _, tt := range []struct {
		name, query, contentType string
		body                     string
		status                   int
		code                     string
	}{
		{"typo in dry_run", "?dry_run=ture", "text/markdown", valid, 400, "bad_request"},
		{"dry_run=1", "?dry_run=1", "text/markdown", valid, 400, "bad_request"},
		{"empty dry_run", "?dry_run=", "text/markdown", valid, 400, "bad_request"},
		{"two dry_run", "?dry_run=false&dry_run=true", "text/markdown", valid, 400, "bad_request"},
		{"broken query", "?dry_run=true;x", "text/markdown", valid, 400, "bad_request"},
		{"JSON", "", "application/json", valid, 415, "unsupported_media_type"},
		{"form", "", "multipart/form-data; boundary=x", valid, 415, "unsupported_media_type"},
		{"no type", "", "", valid, 415, "unsupported_media_type"},
		{"empty", "", "text/plain", "", 422, "invalid_format"},
		{"not UTF-8", "", "text/plain", valid + "\xff", 422, "invalid_format"},
		{"ok", "?dry_run=true", "text/plain; charset=utf-8", valid, 200, `"added":1`},
	} {
		rec := a.post(budi, tt.query, tt.contentType, strings.NewReader(tt.body))
		if rec.Code != tt.status || !strings.Contains(rec.Body.String(), tt.code) {
			t.Errorf("%s: %d %s, want %d %s", tt.name, rec.Code, rec.Body, tt.status, tt.code)
		}
	}

	// The announced size is enough to refuse a file.
	r := httptest.NewRequest("POST", importPath, failingReader{t})
	r.Header.Set("Test-User", "1")
	r.Header.Set("Content-Type", "text/markdown")
	r.ContentLength = mdcodec.MaxBytes + 1
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	if rec.Code != 413 {
		t.Errorf("too large: %d", rec.Code)
	}
	// Without it, reading stops at the limit. That size itself is fine.
	padded := valid + strings.Repeat("\n", mdcodec.MaxBytes-len(valid))
	for extra, status := range map[string]int{"": 200, "\n": 413} {
		body := io.MultiReader(strings.NewReader(padded), strings.NewReader(extra)) // httptest cannot know the size
		if rec := a.post(budi, "?dry_run=true", "text/markdown", body); rec.Code != status {
			t.Errorf("%d bytes: %d, want %d", len(padded)+len(extra), rec.Code, status)
		}
	}
	broken := io.MultiReader(strings.NewReader(valid), errReader{})
	if rec := a.post(budi, "", "text/markdown", broken); rec.Code != 400 {
		t.Errorf("broken connection: %d", rec.Code)
	}
	if n := a.total(); n != 0 {
		t.Errorf("%d annotations stored", n)
	}
	a.want(404, "GET", "/books/9/annotations/export", "", notFound)
	for _, path := range []string{"GET /annotations", "GET /books/1/annotations/export", "POST " + importPath} {
		method, path, _ := strings.Cut(path, " ")
		if rec := a.do(0, method, path, ""); rec.Code != 401 {
			t.Errorf("%s without login: %d", path, rec.Code)
		}
	}
	if rec := a.post(99, "", "text/markdown", strings.NewReader(valid)); rec.Code != 401 {
		t.Errorf("deleted user: %d %s", rec.Code, rec.Body)
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, errors.New("connection reset") }

// An import is saved as a whole or not at all.
func TestImportIsAtomic(t *testing.T) {
	a := newSampleAPI(t)
	a.exec(`CREATE TRIGGER boom BEFORE INSERT ON notes WHEN NEW.body = 'boom' BEGIN SELECT RAISE(ABORT, 'disk detail'); END`)
	file := sample(t, "valid-basic.md") + "\n> kutipan\n<!-- agam:highlight {\"page\":1,\"color\":\"red\",\"rects\":[[0,0,1,1]]} -->\n\n**Note:** boom\n"
	if rec := a.send(budi, "", file); rec.Code != 500 || strings.Contains(rec.Body.String(), "disk detail") {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
	if n := a.total(); n != 0 {
		t.Errorf("%d annotations of a failed import are stored", n)
	}
	a.exec("DROP TRIGGER boom")
	if got := a.imports(budi, file).Summary; got != (importSummary{9, 9, 0, 0}) {
		t.Errorf("afterwards: %+v", got)
	}
}

// Color, visibility and bookmark labels do not make an annotation another one;
// everything else does.
func TestImportDuplicates(t *testing.T) {
	a := newSampleAPI(t)
	a.create(budi, "/highlights", `{"book_id":1,"page":1,"quote":" a\r\nb ","rects":[[0.10,0,1e-1,1]],"is_public":true}`)
	a.create(budi, "/notes", `{"book_id":1,"highlight_id":1,"body":"n\r\n"}`)
	a.create(budi, "/notes", `{"book_id":1,"page":1,"body":"n"}`)
	a.create(budi, "/bookmarks", `{"book_id":1,"page":1,"label":"x"}`)
	highlight := func(page int, quote, rects, note string) string {
		s := fmt.Sprintf("\n> %s\n<!-- agam:highlight {\"page\":%d,\"color\":\"red\",\"rects\":%s} -->\n", quote, page, rects)
		if note != "" {
			s += "**Note:** " + note + "\n"
		}
		return s
	}
	file := front
	want := ""
	for _, item := range []struct{ text, status string }{
		{highlight(1, "a\n> b", "[[0.1,0,0.1,1]]", "n"), statusSkipped},
		{highlight(1, "a\n> b", "[[0.1,0,0.1,1]]", ""), statusAdded},
		{highlight(1, "a\n> b", "[[0.1,0,0.1,1]]", "m"), statusAdded},
		{highlight(1, "a b", "[[0.1,0,0.1,1]]", "n"), statusAdded},
		{highlight(1, "a\n> b", "[[0.1,0,0.1,0.9]]", "n"), statusAdded},
		{highlight(2, "a\n> b", "[[0.1,0,0.1,1]]", "n"), statusAdded},
		{highlight(2, "a\n> b", "[[0.1,0,0.1,1]]", "n"), statusSkipped},
		{"\n<!-- agam:note {\"page\":1} -->\nn\n", statusSkipped},
		{"\n<!-- agam:note {\"page\":2} -->\nn\n", statusAdded},
		{"\n<!-- agam:note {\"page\":2} -->\nn\n", statusSkipped},
		{"\n- Halaman 1 — y <!-- agam:bookmark {\"page\":1} -->\n", statusSkipped},
		{"\n- Halaman 433 <!-- agam:bookmark {\"page\":433} -->\n", statusFailed},
	} {
		file += item.text
		want += item.status + " "
	}
	got := ""
	for _, item := range a.imports(budi, file).Items {
		got += item.Status + " "
	}
	if got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if n := a.count("SELECT count(*) FROM bookmarks WHERE label = 'x'"); n != 1 {
		t.Error("the import changed a bookmark")
	}
}

// A report has a limited size. The summary counts everything.
func TestImportReportLimit(t *testing.T) {
	a := newSampleAPI(t)
	errors, notes := maxFailedItems+5, maxOtherItems+5
	file := front + "<!-- agam:note {\"page\":1} -->\npertama\n" + strings.Repeat("<!-- agam:x -->\n", errors)
	got := a.imports(budi, file)
	if want := (importSummary{errors + 1, 1, 0, errors}); got.Summary != want || len(got.Items) != maxFailedItems+1 {
		t.Errorf("%+v with %d items, want %+v", got.Summary, len(got.Items), want)
	}
	file = front + strings.Repeat("<!-- agam:note {\"page\":1} -->\npertama\n", notes) + "<!-- agam:x -->\n"
	got = a.imports(budi, file)
	if want := (importSummary{notes + 1, 0, notes, 1}); got.Summary != want || len(got.Items) != maxOtherItems+1 {
		t.Errorf("%+v with %d items, want %+v", got.Summary, len(got.Items), want)
	}
}

func TestImportRateLimit(t *testing.T) {
	a := newSampleAPI(t)
	file := sample(t, "valid-basic.md")
	status := func(user int, query string) int {
		t.Helper()
		rec := a.post(user, query, "text/markdown", strings.NewReader(file))
		if rec.Code == 429 && (rec.Header().Get("Retry-After") != "60" || !strings.Contains(rec.Body.String(), `"retry_after_seconds":60`)) {
			t.Errorf("Retry-After %s: %s", rec.Header().Get("Retry-After"), rec.Body)
		}
		return rec.Code
	}
	for i := range importLimit {
		if got := status(budi, []string{"", "?dry_run=true", "?dry_run=x"}[i%3]); got == 429 {
			t.Fatalf("request %d is refused", i+1)
		}
	}
	if got := status(budi, "?dry_run=true"); got != 429 {
		t.Errorf("request %d: %d, want 429", importLimit+1, got)
	}
	if got := status(siti, ""); got != 200 {
		t.Errorf("another user: %d", got)
	}
	a.now = a.now.Add(importWindow)
	if got := status(budi, ""); got != 200 {
		t.Errorf("a minute later: %d", got)
	}
}

// A user who sends a file slowly keeps nobody else waiting. A second file of the
// same user waits, and a waiting request can be cancelled.
func TestImportTurns(t *testing.T) {
	a := newSampleAPI(t)
	file := sample(t, "valid-basic.md")
	slow, client := io.Pipe()
	first := make(chan int, 1)
	go func() { first <- a.post(budi, "", "text/markdown", slow).Code }()
	if _, err := io.WriteString(client, file[:100]); err != nil { // the server reads, so it has the turn
		t.Fatal(err)
	}
	other := make(chan int, 1)
	go func() { other <- a.post(siti, "", "text/markdown", strings.NewReader(file)).Code }()
	select {
	case code := <-other:
		if code != 200 {
			t.Errorf("another user: %d", code)
		}
	case <-time.After(30 * time.Second):
		t.Error("another user waits for the slow file")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	r := httptest.NewRequestWithContext(ctx, "POST", importPath, failingReader{t})
	r.Header.Set("Test-User", "1")
	r.Header.Set("Content-Type", "text/markdown")
	a.h.ServeHTTP(httptest.NewRecorder(), r)

	second := make(chan string, 1)
	go func() { second <- a.post(budi, "", "text/markdown", strings.NewReader(file)).Body.String() }()
	_, err := io.WriteString(client, file[100:])
	if err = errors.Join(err, client.Close()); err != nil {
		t.Fatal(err)
	}
	if code := <-first; code != 200 {
		t.Errorf("slow file: %d", code)
	}
	if body := <-second; !strings.Contains(body, `"summary":{"total":8,"added":0,"skipped":8,"failed":0}`) {
		t.Errorf("second file: %s", body)
	}
}
