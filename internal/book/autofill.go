package book

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
	"github.com/bryanagamk/agam-bookshelf/internal/pdfmeta"
)

var fileExtension = regexp.MustCompile(`(?i)\.pdf$`)

// autofill replaces what the PDF says about a new book by what Crossref (for a
// paper with a DOI), Google Books or Open Library knows, if one of them certainly
// has this book. firstPage is the text of the first page, if known. Otherwise, and
// after any failure, the book stays as it is: the upload has succeeded already.
func (h *handlers) autofill(ctx context.Context, userID int64, filename, firstPage string, result *uploadResult) {
	// The upload cannot be repeated, so this does not end with the request. The
	// search has its own time limit.
	ctx = context.WithoutCancel(ctx)
	id := result.Book.ID
	warn := func(msg string, err error) {
		// None of these errors contain the API key, see enrich.Client.
		h.Logger.WarnContext(ctx, "info for a new book: "+msg, "book_id", id, "err", err)
	}

	var b Detail
	err := h.DB.View(ctx, func(tx *sql.Tx) (err error) {
		b, err = Get(ctx, tx, userID, id)
		return err
	})
	if err != nil {
		warn("not loaded", err)
		return
	}
	about := slices.Concat([]string{fileExtension.ReplaceAllString(filename, ""), b.Title, b.Description}, b.Tags)
	q := enrich.Query{Title: b.Title, ISBN: enrich.FindISBN(about...)}
	if q.Title == pdfmeta.FallbackTitle {
		q.Title = ""
	}
	if len(b.Authors) > 0 {
		q.Author = b.Authors[0]
	}
	// First, because a paper may also name the ISBN of the proceedings.
	found, warnings := h.enrichClient.MatchPaper(ctx, about, firstPage)
	if found == nil {
		var more []error
		found, more, err = h.enrichClient.Match(ctx, q)
		warnings = append(warnings, more...)
	}
	for _, w := range warnings {
		warn("provider problem", w)
	}
	if err != nil && !errors.Is(err, enrich.ErrNoQuery) {
		warn("search failed", err)
	}
	if found == nil {
		return
	}

	err = h.DB.Write(ctx, func(tx *sql.Tx) error {
		// Somebody may have edited or deleted the book meanwhile.
		var untouched bool
		if err := tx.QueryRowContext(ctx, "SELECT updated_at = created_at FROM books WHERE id = ?", id).Scan(&untouched); err != nil {
			return err
		}
		if !untouched {
			return errors.New("the book was edited meanwhile")
		}
		tags, err := mergeTags(ctx, tx, access.Viewer(userID), found.Tags, b.Tags)
		if err != nil {
			return err
		}
		u := infoUpdate(found, tags)
		if invalid := u.clean(); len(invalid) > 0 {
			return fmt.Errorf("unusable info: %v", map[string]string(invalid))
		}
		if err := db.BooksFTS.Update(ctx, tx, id, func() error { return u.apply(ctx, tx, id) }); err != nil {
			return err
		}
		cards, err := catalog.Books(ctx, tx, access.Viewer(userID), userID, []int64{id})
		if err != nil {
			return err
		}
		if len(cards) != 1 {
			return fmt.Errorf("book %d is missing", id)
		}
		b.Book = cards[0]
		return nil
	})
	if err != nil {
		warn("not saved", err)
		return
	}
	result.Book, result.InfoSource = b.Book, &found.Source
}

// infoUpdate sets what the provider knows; the rest stays as the PDF says it, also
// the series, which no provider knows.
func infoUpdate(c *enrich.Candidate, tags []string) update {
	u := update{Title: c.Title, Description: c.Description, ISBN: c.ISBN, Publisher: c.Publisher, Language: c.Language, Tags: &tags}
	if len(c.Authors) > 0 {
		u.Authors = &c.Authors
	}
	if c.PublishedYear != nil {
		year := int64(*c.PublishedYear)
		u.PublishedYear = nullable[int64]{set: true, value: &year}
	}
	return u
}

// mergeTags appends the tags of the PDF to those of the provider. A tag that
// other books, as far as the viewer sees them, already have in another case is
// written like theirs.
func mergeTags(ctx context.Context, tx *sql.Tx, viewer access.Viewer, lists ...[]string) ([]string, error) {
	merged := []string{}
	for _, name := range slices.Concat(lists...) {
		if len(merged) == maxTags {
			break
		}
		if slices.ContainsFunc(merged, func(m string) bool { return strings.EqualFold(m, name) }) {
			continue
		}
		err := tx.QueryRowContext(ctx, `SELECT t.name FROM tags t JOIN book_tags bt ON bt.tag_id = t.id
			WHERE t.name = ? COLLATE NOCASE AND `+access.Visible(viewer, "bt.book_id")+` GROUP BY t.id ORDER BY count(*) DESC, t.id LIMIT 1`, name).Scan(&name)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		merged = append(merged, name)
	}
	return merged, nil
}
