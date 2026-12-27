package annotation

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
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

// loadOwn is loadBook for the user themselves.
func loadOwn(ctx context.Context, q db.Queryer, userID, bookID int64) (bookAnnotations, error) {
	return loadBook(ctx, q, access.Viewer(userID), userID, bookID)
}

// loadExport returns the annotations of a user in a book. Like loadBook, it
// needs a transaction and may return sql.ErrNoRows.
func loadExport(ctx context.Context, q db.Queryer, userID, bookID int64) (e export, err error) {
	a, err := loadOwn(ctx, q, userID, bookID) // also checks that the user sees the book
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
	w.Header().Set("Content-Disposition", contentDisposition(e.meta.BookTitle, id))
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(file) // the client may be gone
}

// contentDisposition names the file "clean-architecture-anotasi.md" for "Clean
// Architecture". The name in filename has only a-z, 0-9 and "-", which is safe in
// a header and on every system. If letters are lost that way, it has the id of the
// book as well, so that two books never share it by that, and filename* has the
// title in its own script (RFC 6266), which all current browsers prefer.
func contentDisposition(title string, bookID int64) string {
	const suffix = "anotasi.md"
	ascii, complete := slug(norm.NFKD.String(strings.ToLower(title)), func(r rune) bool {
		return r >= 'a' && r <= 'z' || r >= '0' && r <= '9'
	})
	if complete && ascii != "" {
		return fmt.Sprintf(`attachment; filename="%s-%s"`, ascii, suffix)
	}
	if ascii != "" {
		ascii += "-"
	}
	header := fmt.Sprintf(`attachment; filename="%sbuku-%d-%s"`, ascii, bookID, suffix)
	if full, _ := slug(norm.NFC.String(strings.ToLower(title)), isWordRune); full != "" {
		// PathEscape leaves nothing unescaped that filename* does not allow, as the
		// name has only letters, digits, accents, "-" and ".".
		header += "; filename*=UTF-8''" + url.PathEscape(full+"-"+suffix)
	}
	return header
}

func isWordRune(r rune) bool {
	return r != utf8.RuneError && (unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r))
}

// slug joins the allowed parts of s with "-". Accents go with their letter. It is
// incomplete if other letters or digits are left out.
func slug(s string, allowed func(rune) bool) (_ string, complete bool) {
	const maxLen = 80 // bytes; a single character may exceed it
	var b strings.Builder
	complete = true
	for _, r := range s {
		switch {
		case allowed(r):
			if b.Len() < maxLen {
				b.WriteRune(r)
			}
		case unicode.IsMark(r):
		default:
			complete = complete && !unicode.IsLetter(r) && !unicode.IsNumber(r)
			if s := b.String(); s != "" && b.Len() < maxLen && !strings.HasSuffix(s, "-") {
				b.WriteByte('-')
			}
		}
	}
	return strings.Trim(b.String(), "-"), complete
}
