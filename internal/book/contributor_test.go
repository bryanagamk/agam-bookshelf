package book

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
)

// Everybody who sees a book learns the name of its uploader, and nothing else about them (PRD D56).
func TestUploader(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ?, display_name = 'Sari' WHERE id = 2", auth.RoleContributor)
	id, _, _ := e.addBook("Buku", false)
	// answer returns the status and, as it was sent, the field uploader.
	answer := func(user int64) string {
		t.Helper()
		rec := e.do(user, http.MethodGet, fmt.Sprintf("/books/%d", id), "", "")
		var body struct {
			Uploader json.RawMessage `json:"uploader"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf("%d %s", rec.Code, body.Uploader)
	}
	want := func(what string, answers ...string) {
		t.Helper()
		for i, want := range answers {
			if got := answer(int64(i + 1)); got != want {
				t.Errorf("%s, user %d: %s, want %s", what, i+1, got, want)
			}
		}
	}
	const (
		nobody = `200 null`
		other  = `200 {"display_name":"Sari","is_you":false}`
		you    = `200 {"display_name":"Sari","is_you":true}`
		hidden = `404 `
	)
	want("not recorded", nobody, nobody, nobody)
	e.exec("UPDATE books SET uploaded_by = 2 WHERE id = ?", id)
	want("recorded", other, you, other)
	e.exec("UPDATE books SET is_private = 1 WHERE id = ?", id)
	want("private", other, you, hidden)
	e.exec("DELETE FROM users WHERE id = 2")
	want("private, uploader deleted", nobody)
	e.exec("UPDATE books SET is_private = 0 WHERE id = ?", id)
	want("uploader deleted", nobody)
	if got := answer(3); got != nobody {
		t.Errorf("uploader deleted, reader: %s", got)
	}
}

// Users: 1 is an admin, 2 a contributor, 3 a reader.
func TestContributorManagesOwnBooks(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id = 2", auth.RoleContributor)
	own, _, _ := e.addBook("Milik Sendiri", false)
	foreign, _, _ := e.addBook("Milik Admin", false)
	old, _, _ := e.addBook("Buku Lama", false) // from before uploaders were recorded
	e.exec("UPDATE books SET uploaded_by = 2 WHERE id = ?", own)
	e.exec("UPDATE books SET uploaded_by = 1 WHERE id = ?", foreign)

	for _, c := range []struct {
		user, book int64
		want       bool
	}{{1, own, true}, {1, foreign, true}, {1, old, true}, {2, own, true}, {2, foreign, false}, {2, old, false}, {3, own, false}} {
		if got := e.get(c.user, c.book).CanEdit; got != c.want {
			t.Errorf("can_edit of user %d for book %d = %v, want %v", c.user, c.book, got, c.want)
		}
	}

	routes := []struct{ method, path, contentType, body string }{
		{http.MethodPatch, "", "application/json", `{"title":"Baru"}`},
		{http.MethodGet, "/delete-impact", "", ""},
		{http.MethodPut, "/cover", "text/plain", "x"},            // 415 if allowed
		{http.MethodGet, "/enrich?title=&author=&isbn=", "", ""}, // 422 if allowed
		{http.MethodDelete, "", "", ""},
	}
	request := func(user, book int64, i int) (rec int) {
		r := routes[i]
		return e.do(user, r.method, fmt.Sprintf("/books/%d%s", book, r.path), r.contentType, r.body).Code
	}
	allowed := []int{200, 200, 415, 422, 204}
	for i, r := range routes {
		for _, id := range []int64{foreign, old} {
			if got := request(2, id, i); got != http.StatusForbidden {
				t.Errorf("%s %s of book %d by a contributor: %d, want 403", r.method, r.path, id, got)
			}
		}
		if got := request(3, own, i); got != http.StatusForbidden {
			t.Errorf("%s %s by a reader: %d, want 403", r.method, r.path, got)
		}
		if got := request(2, 999, i); got != http.StatusNotFound {
			t.Errorf("%s %s of no book: %d, want 404", r.method, r.path, got)
		}
		if got := request(2, own, i); got != allowed[i] {
			t.Errorf("%s %s of the own book: %d, want %d", r.method, r.path, got, allowed[i])
		}
	}
	if n := e.count("SELECT count(*) FROM books WHERE title IN ('Milik Admin', 'Buku Lama')"); n != 2 {
		t.Errorf("%d books of others are left unchanged, want 2", n)
	}

	// Who is no longer a contributor loses the own books too.
	e.exec("UPDATE books SET uploaded_by = 2 WHERE id = ?", old)
	e.exec("UPDATE users SET role = 'reader' WHERE id = 2")
	if got := request(2, old, 0); got != http.StatusForbidden || e.get(2, old).CanEdit {
		t.Errorf("a former contributor may still edit: %d", got)
	}
	// Books outlive their uploader.
	e.exec("DELETE FROM users WHERE id = 2")
	if n := e.count("SELECT count(*) FROM books WHERE id = ? AND uploaded_by IS NULL", old); n != 1 {
		t.Error("the book of a deleted user is gone or still has an uploader")
	}
}
