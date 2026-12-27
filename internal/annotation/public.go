package annotation

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Owner is the UserRef schema of the API: all that others see of a user.
type Owner struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"display_name"`
}

type publicHighlight struct {
	Highlight
	Owner Owner `json:"owner"`
}

type publicNote struct {
	Note
	Owner Owner `json:"owner"`
}

// publicAnnotations is the PublicAnnotations schema of the API.
type publicAnnotations struct {
	BookID     int64             `json:"book_id"`
	Highlights []publicHighlight `json:"highlights"`
	PageNotes  []publicNote      `json:"page_notes"`
}

// loadPublic returns what users other than userID made public in a book. Like
// loadBook, it needs a transaction and may return sql.ErrNoRows.
func loadPublic(ctx context.Context, q db.Queryer, userID, bookID int64) (publicAnnotations, error) {
	a := publicAnnotations{BookID: bookID, Highlights: []publicHighlight{}, PageNotes: []publicNote{}}
	viewer := access.Viewer(userID)
	if _, err := pageCount(ctx, q, viewer, bookID); err != nil {
		return a, err
	}
	highlights, err := queryHighlights(ctx, q, viewer,
		"h.book_id = ? AND h.is_public = 1 AND h.user_id <> ? ORDER BY h.page, h.created_at, h.id", bookID, userID)
	if err != nil {
		return a, err
	}
	// Notes on a highlight are part of it. Their own is_public means nothing.
	notes, err := queryNotes(ctx, q, viewer,
		"n.book_id = ? AND n.highlight_id IS NULL AND n.is_public = 1 AND n.user_id <> ? ORDER BY n.page, n.created_at, n.id", bookID, userID)
	if err != nil {
		return a, err
	}
	list, err := query(ctx, q, func(rows *sql.Rows) (o Owner, err error) {
		return o, rows.Scan(&o.ID, &o.DisplayName)
	}, "SELECT id, display_name FROM users", nil)
	if err != nil {
		return a, err
	}
	owners := make(map[int64]Owner, len(list))
	for _, o := range list {
		owners[o.ID] = o
	}
	for _, h := range highlights {
		a.Highlights = append(a.Highlights, publicHighlight{h, owners[h.UserID]})
	}
	for _, n := range notes {
		a.PageNotes = append(a.PageNotes, publicNote{n, owners[n.UserID]})
	}
	return a, nil
}

// orModerate turns the errForbidden of ownHighlight and ownNote into nil for
// admins, who may delete what others made public. Private annotations stay
// sql.ErrNoRows for them too. Use it only for deletes. It reads the role again:
// it may have changed since the request was authenticated.
func orModerate(ctx context.Context, tx *sql.Tx, userID int64, err error) error {
	if !errors.Is(err, errForbidden) {
		return err
	}
	var role auth.Role
	if roleErr := tx.QueryRowContext(ctx, "SELECT role FROM users WHERE id = ?", userID).Scan(&role); roleErr != nil {
		return roleErr
	}
	if role == auth.RoleAdmin {
		return nil
	}
	return err
}

// audit logs that an admin deleted an annotation of somebody else. It has no
// text of the annotation, because logs are kept elsewhere and longer.
func (h handlers) audit(r *http.Request, action string, ownerID, bookID, id int64) {
	if userID(r) != ownerID {
		audit.Log(r.Context(), h.Logger, action, "owner_id", ownerID, "book_id", bookID, "annotation_id", id)
	}
}
