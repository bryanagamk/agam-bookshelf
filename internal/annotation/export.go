package annotation

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/annotation/mdcodec"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// export is what an export file is made of.
type export struct {
	meta       mdcodec.Meta
	bookmarks  []mdcodec.Bookmark
	highlights []mdcodec.Highlight
	notes      []mdcodec.PageNote
}

// loadExport returns the annotations of a user in a book. Like loadBook, it
// needs a transaction and may return sql.ErrNoRows.
func loadExport(ctx context.Context, q db.Queryer, userID, bookID int64) (e export, err error) {
	a, err := loadBook(ctx, q, userID, bookID)
	if err != nil {
		return e, err
	}
	// There is no name if the user was deleted meanwhile.
	err = q.QueryRowContext(ctx, `SELECT title, file_sha256, coalesce((SELECT display_name FROM users WHERE id = ?), '')
		FROM books WHERE id = ?`, userID, bookID).Scan(&e.meta.BookTitle, &e.meta.BookSHA256, &e.meta.ExportedBy)
	if err != nil {
		return e, err
	}
	for _, b := range a.Bookmarks {
		e.bookmarks = append(e.bookmarks, mdcodec.Bookmark{Page: int(b.Page), Label: b.Label})
	}
	for _, h := range a.Highlights {
		x := mdcodec.Highlight{Page: int(h.Page), Color: h.Color, Quote: h.Quote}
		if err := json.Unmarshal(h.Rects, &x.Rects); err != nil {
			return e, fmt.Errorf("rects of highlight %d: %w", h.ID, err)
		}
		if h.Note != nil {
			x.Note = h.Note.Body
		}
		e.highlights = append(e.highlights, x)
	}
	for _, n := range a.PageNotes {
		e.notes = append(e.notes, mdcodec.PageNote{Page: int(n.Page), Body: n.Body})
	}
	return e, nil
}

func (h handlers) export(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "bookId")
	var e export
	if err == nil {
		err = h.view(r.Context(), func(q db.Queryer) error {
			e, err = loadExport(r.Context(), q, userID(r), id)
			return err
		})
	}
	var file []byte
	if err == nil {
		e.meta.ExportedAt = h.now()
		file, err = mdcodec.Encode(e.meta, e.bookmarks, e.highlights, e.notes)
	}
	if err != nil {
		h.respond(w, r, 0, nil, err)
		return
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+fileName(e.meta.BookTitle)+`"`)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(file) // the client may be gone
}

// fileName returns "clean-architecture-anotasi.md" for "Clean Architecture". It
// has only a-z, 0-9 and "-", which is safe in a header and on every system.
func fileName(title string) string {
	const maxLen = 80
	var b strings.Builder
	for _, r := range norm.NFKD.String(strings.ToLower(title)) {
		switch {
		case b.Len() >= maxLen:
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
		case r < 0x300 || r > 0x36f: // not an accent, which goes with its letter
			if s := b.String(); s != "" && !strings.HasSuffix(s, "-") {
				b.WriteByte('-')
			}
		}
	}
	if slug := strings.Trim(b.String(), "-"); slug != "" {
		return slug + "-anotasi.md"
	}
	return "anotasi.md"
}
