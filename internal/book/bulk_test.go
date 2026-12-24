package book

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
)

func (e *env) sendJSON(user int64, method, target, body string) *httptest.ResponseRecorder {
	e.Helper()
	return e.do(user, method, target, "application/json", body)
}

func TestDownloadPermission(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, _ := e.addBook("Buku", false)
	file := fmt.Sprintf("/books/%d/file", id)
	open := func(user int64, target, dest string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Header.Set("Sec-Fetch-Dest", dest)
		return e.serve(user, req)
	}
	if e.get(2, id).DownloadAllowed {
		t.Error("allowed without a decision of an admin")
	}
	rec := e.getFile(2, file+"?disposition=attachment")
	e.wantError(rec, 403, "forbidden")
	if rec.Header().Get("Location") != "" || rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("header %v", rec.Header())
	}
	e.wantError(open(2, file, "document"), 403, "forbidden")
	e.wantError(open(2, file, "iframe"), 403, "forbidden")
	e.wantRedirect(open(2, file, "empty"), pdf, "no-store") // the web reader
	e.wantRedirect(e.getFile(1, file+"?disposition=attachment"), pdf, "no-store")
	e.wantRedirect(open(1, file, "document"), pdf, "no-store")

	if b := decode[Detail](e, e.patch(id, `{"download_allowed":true}`)); !b.DownloadAllowed || b.Title != "Buku" {
		t.Errorf("got %+v", b)
	}
	e.wantRedirect(e.getFile(2, file+"?disposition=attachment"), pdf, "no-store")
	e.wantRedirect(open(2, file, "document"), pdf, "no-store")
	decode[Detail](e, e.patch(id, `{"title":"Lain"}`)) // leaves it as it is
	if !e.get(2, id).DownloadAllowed {
		t.Error("another change took the permission away")
	}
	decode[Detail](e, e.patch(id, `{"download_allowed":false}`))
	e.wantError(e.getFile(2, file+"?disposition=attachment"), 403, "forbidden")
}

// Contributors are readers here, even for the books that they uploaded.
func TestContributorsMayNotAllowDownloads(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id = 2", auth.RoleContributor)
	id, pdf, _ := e.addBook("Buku", false)
	e.exec("UPDATE books SET uploaded_by = 2 WHERE id = ?", id)
	book := fmt.Sprintf("/books/%d", id)
	ids := fmt.Sprintf(`{"ids":[%d]}`, id)

	for _, allowed := range []string{"true", "false"} {
		e.wantError(e.sendJSON(2, "PATCH", book, `{"title":"Lain","download_allowed":`+allowed+`}`), 403, "forbidden")
	}
	e.wantError(e.sendJSON(2, "PATCH", "/books", strings.TrimSuffix(ids, "}")+`,"download_allowed":true}`), 403, "forbidden")
	e.wantError(e.sendJSON(2, "POST", "/books/delete", ids), 403, "forbidden")
	e.wantError(e.sendJSON(2, "POST", "/books/delete-impact", ids), 403, "forbidden")
	if b := e.get(2, id); b.DownloadAllowed || b.Title != "Buku" {
		t.Errorf("a refused request changed the book: %+v", b)
	}
	e.wantError(e.getFile(2, book+"/file?disposition=attachment"), 403, "forbidden")

	decode[Detail](e, e.patch(id, `{"download_allowed":true}`))
	decode[Detail](e, e.sendJSON(2, "PATCH", book, `{"title":"Lain"}`)) // leaves the permission
	e.wantRedirect(e.getFile(2, book+"/file?disposition=attachment"), pdf, "no-store")
}

func TestUpdateMany(t *testing.T) {
	e := newEnv(t, nil)
	a, _, _ := e.addBook("A", false)
	b, _, _ := e.addBook("B", false)
	c, _, _ := e.addBook("C", false)
	decode[Detail](e, e.patch(a, `{"download_allowed":true}`))
	before := e.get(1, a).UpdatedAt
	e.audited()

	body := fmt.Sprintf(`{"ids":[%d,%d,%d,999],"download_allowed":true}`, a, b, b)
	if got := decode[BooksChanged](e, e.sendJSON(1, "PATCH", "/books", body)); got.Count != 1 {
		t.Errorf("changed %d, want only b", got.Count)
	}
	if got, want := fmt.Sprint(e.audited()), fmt.Sprintf("[update_book actor_id=1 book_id=%d fields=[download_allowed]]", b); got != want {
		t.Errorf("logged %s, want %s", got, want)
	}
	if !e.get(1, a).UpdatedAt.Equal(before) || !e.get(1, b).UpdatedAt.After(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Error("updated_at must change for b only")
	}
	titles := func(query string) (s string) {
		for _, b := range decode[catalog.Page](e, e.getFile(2, "/books?sort=title&"+query)).Items {
			s += b.Title
		}
		return s
	}
	for query, want := range map[string]string{"": "ABC", "download_allowed=true": "AB", "download_allowed=false": "C"} {
		if got := titles(query); got != want {
			t.Errorf("%q: %s, want %s", query, got, want)
		}
	}
	e.wantError(e.getFile(2, "/books?download_allowed=1"), 422, "validation_failed", "download_allowed")
	page := decode[catalog.Page](e, e.getFile(2, "/books?sort=title&download_allowed=true&limit=1"))
	e.wantError(e.getFile(2, "/books?sort=title&download_allowed=false&limit=1&cursor="+*page.NextCursor), 400, "bad_request")

	decode[BooksChanged](e, e.sendJSON(1, "PATCH", "/books", fmt.Sprintf(`{"ids":[%d,%d,%d],"download_allowed":false}`, a, b, c)))
	if got := titles("download_allowed=true"); got != "" {
		t.Errorf("still allowed: %s", got)
	}
}

func TestDeleteMany(t *testing.T) {
	e, id, other, otherPDF, otherCover := seedDeletion(t)
	third, _, _ := e.addBook("Ketiga", true)
	e.annotate(2, third, 1)
	e.exec("INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, ?)", third)
	body := fmt.Sprintf(`{"ids":[%d,%d,%d,999]}`, id, third, third)

	got := decode[ManyImpact](e, e.sendJSON(1, "POST", "/books/delete-impact", body))
	one := decode[Impact](e, e.do(1, "GET", fmt.Sprintf("/books/%d/delete-impact", id), "", ""))
	two := decode[Impact](e, e.do(1, "GET", fmt.Sprintf("/books/%d/delete-impact", third), "", ""))
	// Users and shelves are not counted twice.
	if want := (ManyImpact{2, one.AnnotationCount + two.AnnotationCount, one.ReviewCount, 3, 2}); got != want {
		t.Errorf("impact %+v, want %+v", got, want)
	}
	if n := e.count("SELECT count(*) FROM books"); n != 3 {
		t.Fatalf("the preview left %d books", n)
	}

	e.audited()
	if got := decode[BooksChanged](e, e.sendJSON(1, "POST", "/books/delete", body)); got.Count != 2 {
		t.Errorf("deleted %d", got.Count)
	}
	if got, want := fmt.Sprint(e.audited()), fmt.Sprintf("[delete_book actor_id=1 book_id=%d delete_book actor_id=1 book_id=%d]", id, third); got != want {
		t.Errorf("logged %s, want %s", got, want)
	}
	e.wantObjects("after the deletion", otherPDF, otherCover)
	if b := e.get(3, other); b.MyAnnotationCounts != (AnnotationCounts{1, 4, 5}) || len(b.Authors) != 1 {
		t.Errorf("the other book changed: %+v", b)
	}
	if got := decode[BooksChanged](e, e.sendJSON(1, "POST", "/books/delete", body)); got.Count != 0 {
		t.Errorf("deleted %d again", got.Count)
	}
}

func TestBulkRefusals(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("A", false)
	tooMany, err := json.Marshal(map[string]any{"ids": make([]int64, maxSelected+1), "download_allowed": true})
	if err != nil {
		t.Fatal(err)
	}
	one := fmt.Sprintf(`{"ids":[%d]}`, id)
	for _, op := range [][2]string{{"PATCH", "/books"}, {"POST", "/books/delete"}, {"POST", "/books/delete-impact"}} {
		valid := one
		if op[0] == "PATCH" {
			valid = strings.TrimSuffix(one, "}") + `,"download_allowed":true}`
		}
		e.wantError(e.sendJSON(0, op[0], op[1], valid), 401, "unauthorized")
		e.wantError(e.sendJSON(2, op[0], op[1], valid), 403, "forbidden")
		for _, ids := range []string{"[]", "null", "[0]", "[-1]"} {
			e.wantError(e.sendJSON(1, op[0], op[1], strings.Replace(valid, fmt.Sprintf("[%d]", id), ids, 1)), 422, "validation_failed", "ids")
		}
	}
	e.wantError(e.sendJSON(1, "PATCH", "/books", string(tooMany)), 422, "validation_failed", "ids")
	e.wantError(e.sendJSON(1, "PATCH", "/books", one), 422, "validation_failed", "download_allowed")
	if n := e.count("SELECT count(*) FROM books WHERE download_allowed = 0"); n != 1 {
		t.Error("a refused request changed something")
	}
}

// The largest request must not block other writers for long.
func TestDeleteManyAtTheLimit(t *testing.T) {
	e := newEnv(t, nil)
	var books selection
	for i := range maxSelected {
		id, _, _ := e.addBook(fmt.Sprintf("Buku %d", i), false)
		books.IDs = append(books.IDs, id)
	}
	body, err := json.Marshal(books)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if got := decode[BooksChanged](e, e.sendJSON(1, "POST", "/books/delete", string(body))); got.Count != maxSelected {
		t.Errorf("deleted %d", got.Count)
	}
	t.Logf("%d books in %v", maxSelected, time.Since(start))
}
