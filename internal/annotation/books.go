package annotation

import (
	"context"
	"database/sql"
	"net/http"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// annotatedBook is the AnnotatedBook schema of the API.
type annotatedBook struct {
	Book   BookRef `json:"book"`
	Counts counts  `json:"counts"`
}

// counts is the AnnotationCounts schema of the API. Notes on a highlight count
// as notes too.
type counts struct {
	Bookmarks  int64 `json:"bookmarks"`
	Highlights int64 `json:"highlights"`
	Notes      int64 `json:"notes"`
}

// loadAnnotatedBooks returns the books in which a user has annotations, the
// last annotated first. The viewer is as for loadBook.
func loadAnnotatedBooks(ctx context.Context, q db.Queryer, viewer access.Viewer, userID int64) ([]annotatedBook, error) {
	return query(ctx, q, func(rows *sql.Rows) (a annotatedBook, err error) {
		var coverKey string
		err = rows.Scan(&a.Book.ID, &a.Book.Title, &a.Book.PageCount, &coverKey, &a.Counts.Bookmarks, &a.Counts.Highlights, &a.Counts.Notes)
		a.Book.CoverURL = catalog.CoverURL(a.Book.ID, coverKey)
		return a, err
	}, `SELECT b.id, b.title, b.page_count, coalesce(b.cover_key, ''), sum(a.kind = 'b'), sum(a.kind = 'h'), sum(a.kind = 'n')
		FROM (
			SELECT book_id, created_at, 'b' AS kind FROM bookmarks WHERE user_id = ?1
			UNION ALL SELECT book_id, created_at, 'h' FROM highlights WHERE user_id = ?1
			UNION ALL SELECT book_id, created_at, 'n' FROM notes WHERE user_id = ?1
		) a JOIN books b ON b.id = a.book_id WHERE `+access.Visible(viewer, "b.id")+`
		GROUP BY b.id ORDER BY max(a.created_at) DESC, b.id DESC`, []any{userID})
}

// annotatedBookList is the AnnotatedBookList schema of the API.
type annotatedBookList struct {
	Items []annotatedBook `json:"items"`
}

func (h handlers) annotatedBooks(w http.ResponseWriter, r *http.Request) {
	var page annotatedBookList
	err := h.view(r.Context(), func(q db.Queryer) (err error) {
		page.Items, err = loadAnnotatedBooks(r.Context(), q, access.Viewer(userID(r)), userID(r))
		return err
	})
	h.respond(w, r, http.StatusOK, page, err)
}
