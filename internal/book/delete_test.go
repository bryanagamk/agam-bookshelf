package book

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
)

// seedDeletion returns a book with data of all users, and another one.
func seedDeletion(t *testing.T) (e *env, id, other int64, otherPDF, otherCover string) {
	e = newEnv(t, nil)
	id, _, _ = e.addBook("Dihapus", true)
	other, otherPDF, otherCover = e.addBook("Tetap", true)
	decode[Detail](e, e.patch(id, `{"authors":["Bersama","Sendiri"],"tags":["bersama","sendiri"]}`))
	decode[Detail](e, e.patch(other, `{"authors":["Bersama"],"tags":["bersama"]}`))
	e.annotate(1, id, 2)
	e.annotate(2, id, 3)
	// The only thing of user 2 in the other book is a review.
	e.exec("INSERT INTO reviews (user_id, book_id, rating) VALUES (2, ?1, 4), (3, ?1, 5), (3, ?2, 1), (2, ?2, 2)", id, other)
	for _, user := range []int{2, 3} { // user 3 has progress and a review
		e.exec("INSERT INTO reading_progress (user_id, book_id, client_updated_at) VALUES (?, ?, '2026-01-01 00:00:00')", user, id)
	}
	e.exec("INSERT INTO shelves (id, user_id, name) VALUES (1, 1, 'a'), (2, 2, 'b'), (3, 3, 'c')")
	e.exec("INSERT INTO shelf_books (shelf_id, book_id) VALUES (1, ?1), (2, ?1), (3, ?2)", id, other)
	e.annotate(3, other, 4)
	return e, id, other, otherPDF, otherCover
}

func TestDeleteImpact(t *testing.T) {
	e, id, other, _, _ := seedDeletion(t)
	for book, want := range map[int64]Impact{
		id:    {BookID: id, BookmarkCount: 2, HighlightCount: 5, NoteCount: 7, ReviewCount: 2, AnnotationCount: 14, AffectedUserCount: 3, ShelfCount: 2},
		other: {BookID: other, BookmarkCount: 1, HighlightCount: 4, NoteCount: 5, ReviewCount: 2, AnnotationCount: 10, AffectedUserCount: 2, ShelfCount: 1},
	} {
		if got := decode[Impact](e, e.do(1, http.MethodGet, fmt.Sprintf("/books/%d/delete-impact", book), "", "")); got != want {
			t.Errorf("got %+v, want %+v", got, want)
		}
	}
}

func (e *env) deleteBook(id int64) {
	e.Helper()
	if rec := e.do(1, http.MethodDelete, fmt.Sprintf("/books/%d", id), "", ""); rec.Code != http.StatusNoContent || rec.Body.Len() != 0 {
		e.Fatalf("delete: %d %s", rec.Code, rec.Body)
	}
}

func TestDelete(t *testing.T) {
	e, id, other, otherPDF, otherCover := seedDeletion(t)
	e.deleteBook(id)
	e.wantObjects("after the deletion", otherPDF, otherCover)
	for _, table := range []string{"bookmarks", "highlights", "notes", "reviews", "reading_progress", "shelf_books", "book_authors", "book_tags"} {
		if n := e.count("SELECT count(*) FROM "+table+" WHERE book_id = ?", id); n != 0 {
			t.Errorf("%d rows left in %s", n, table)
		}
	}
	if b := e.get(3, other); b.MyAnnotationCounts != (AnnotationCounts{1, 4, 5}) || len(b.Authors) != 1 || len(b.MyShelfIDs) != 1 {
		t.Errorf("the other book changed: %+v", b)
	}
	if n := e.count("SELECT (SELECT count(*) FROM authors) * 10 + (SELECT count(*) FROM tags)"); n != 11 {
		t.Errorf("authors and tags: %d, want 1 and 1", n)
	}
	if n := e.count("SELECT count(*) FROM storage_deletions"); n != 0 {
		t.Errorf("%d deletions are still recorded", n)
	}
	e.wantError(e.do(1, http.MethodDelete, fmt.Sprintf("/books/%d", id), "", ""), 404, "not_found")
}

func TestDeleteWhileTheStorageFails(t *testing.T) {
	e, id, other, otherPDF, otherCover := seedDeletion(t)
	e.store.deleteErr = errors.New("storage is down")
	e.deleteBook(id) // the book is gone for the user
	if len(e.objects()) != 4 || e.count("SELECT count(*) FROM storage_deletions") != 2 {
		t.Errorf("objects %v, %d recorded", e.objects(), e.count("SELECT count(*) FROM storage_deletions"))
	}
	if !strings.Contains(e.log.String(), "storage is down") {
		t.Errorf("not logged: %s", e.log)
	}

	// The next purge catches up, whoever calls it.
	e.store.deleteErr = nil
	deps := &app.Deps{DB: e.db, Storage: e.store, Logger: slog.New(slog.DiscardHandler)}
	for range 2 {
		if err := Purge(context.Background(), deps); err != nil {
			t.Fatal(err)
		}
		e.wantObjects("after the purge", otherPDF, otherCover)
	}
	e.deleteBook(other)
	e.wantObjects("at the end")
}

func TestDeleteWithInvalidKey(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("A", false)
	e.exec("UPDATE books SET storage_key = 'elsewhere' WHERE id = ?", id)
	e.deleteBook(id)
	if n := e.count("SELECT count(*) FROM storage_deletions"); n != 0 {
		t.Errorf("%d deletions would be tried forever", n)
	}
}
