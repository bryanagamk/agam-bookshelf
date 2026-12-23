package book

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

func (h *handlers) enrich(w http.ResponseWriter, r *http.Request) {
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	params := r.URL.Query()
	invalid := invalidFields{}
	for name, limit := range map[string]int{"isbn": 17, "title": maxTitle, "author": maxName} {
		if utf8.RuneCountInString(params.Get(name)) > limit {
			invalid[name] = fmt.Sprintf("maksimal %d karakter", limit)
		}
	}
	if len(invalid) > 0 {
		h.writeError(w, r, invalid)
		return
	}
	query, err := h.enrichQuery(r.Context(), id, params)
	if err != nil {
		h.writeError(w, r, err)
		return
	}

	result, err := h.enrichClient.Search(r.Context(), query)
	// None of these errors contain the API key, see enrich.Client.
	for _, warning := range result.Warnings {
		h.Logger.WarnContext(r.Context(), "Fetch Info: provider problem", "book_id", id, "err", warning)
	}
	switch {
	case errors.Is(err, enrich.ErrNoQuery):
		httpx.WriteError(w, http.StatusUnprocessableEntity, "missing_query", "Isi ISBN yang valid atau judul buku untuk mencari info.")
	case errors.Is(err, enrich.ErrUnavailable):
		h.Logger.WarnContext(r.Context(), "Fetch Info: all providers failed", "book_id", id, "err", err)
		httpx.WriteError(w, http.StatusBadGateway, "upstream_error", "Layanan Fetch Info sedang tidak tersedia. Coba lagi nanti.")
	case err != nil:
		httpx.WriteInternalError(w, r, h.Logger, err)
	default:
		httpx.WriteJSON(w, http.StatusOK, result)
	}
}

// enrichQuery is the search for a book, or sql.ErrNoRows if it does not exist.
// Each parameter replaces the value of the book. A valid ISBN wins over title and
// author, so the ISBN of the book is not used if only those are given.
func (h *handlers) enrichQuery(ctx context.Context, id int64, params url.Values) (enrich.Query, error) {
	var q enrich.Query
	var author sql.NullString
	err := h.DB.Read().QueryRowContext(ctx, `SELECT title, coalesce(isbn, ''),
			(SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id ORDER BY ba.rowid LIMIT 1)
		FROM books b WHERE id = ?`, id).Scan(&q.Title, &q.ISBN, &author)
	if err != nil {
		return q, err
	}
	q.Author = author.String
	if params.Has("isbn") || params.Has("title") || params.Has("author") {
		q.ISBN = params.Get("isbn")
	}
	if params.Has("title") {
		q.Title = params.Get("title")
	}
	if params.Has("author") {
		q.Author = params.Get("author")
	}
	return q, nil
}
