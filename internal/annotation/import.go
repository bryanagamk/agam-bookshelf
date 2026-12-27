package annotation

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/annotation/mdcodec"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const (
	statusAdded   = "added"
	statusSkipped = "skipped"
	statusFailed  = "failed"
)

// How many items a report lists, at most. The summary always counts all. A
// 5 MB file can have 370,000 comments with an error, but only about 13,000
// highlights of a normal length.
const (
	maxFailedItems = 1_000
	maxOtherItems  = 20_000 // added and skipped
)

// bodyTimeout is how long the client may take to send the file.
const bodyTimeout = 2 * time.Minute

// importReport is the ImportReport schema of the API.
type importReport struct {
	DryRun  bool          `json:"dry_run"`
	Book    BookRef       `json:"book"`
	Header  importHeader  `json:"header"`
	Summary importSummary `json:"summary"`
	Items   []importItem  `json:"items"`
}

type importHeader struct {
	FormatVersion int     `json:"format_version"`
	BookSHA256    string  `json:"book_sha256"`
	BookTitle     *string `json:"book_title"`
	ExportedBy    *string `json:"exported_by"`
	ExportedAt    *string `json:"exported_at"`
}

type importSummary struct {
	Total   int `json:"total"`
	Added   int `json:"added"`
	Skipped int `json:"skipped"`
	Failed  int `json:"failed"`
}

type importItem struct {
	Line       int             `json:"line"`
	Kind       *mdcodec.Kind   `json:"kind"`
	Status     string          `json:"status"`
	Page       *int            `json:"page"`
	ReasonCode *mdcodec.Reason `json:"reason_code"`
	Reason     *string         `json:"reason"`
	Preview    *string         `json:"preview"`
}

// orNull returns nil, which is null in JSON, for the zero value.
func orNull[T comparable](v T) *T {
	var zero T
	if v == zero {
		return nil
	}
	return &v
}

// add counts an item, and lists it if there is still room.
func (r *importReport) add(status string, e mdcodec.ItemError) {
	r.Summary.Total++
	listed := true
	switch status {
	case statusAdded:
		r.Summary.Added++
		listed = r.Summary.Added+r.Summary.Skipped <= maxOtherItems
	case statusSkipped:
		r.Summary.Skipped++
		listed = r.Summary.Added+r.Summary.Skipped <= maxOtherItems
	case statusFailed:
		r.Summary.Failed++
		listed = r.Summary.Failed <= maxFailedItems
	}
	if listed {
		r.Items = append(r.Items, importItem{
			Line: e.Line, Kind: orNull(e.Kind), Status: status, Page: orNull(e.Page),
			ReasonCode: orNull(e.Reason), Reason: orNull(e.Message), Preview: orNull(e.Preview),
		})
	}
}

// shaMismatchError means that there is no book for the file, or none that
// the user may see.
type shaMismatchError struct{ sha256 string }

func (e *shaMismatchError) Error() string { return "no book with SHA-256 " + e.sha256 }

// merge compares the file with the annotations of the user and reports what is
// new. Every new item goes to store. A dry run differs from an import only in
// store, so both report the same.
func merge(ctx context.Context, q db.Queryer, userID int64, file *mdcodec.File, store func(BookRef, mdcodec.Annotation) error) (*importReport, error) {
	header := file.Header
	book, err := one(queryBooks(ctx, q, access.Viewer(userID), "b.file_sha256 = ?", header.BookSHA256))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &shaMismatchError{header.BookSHA256}
	}
	if err != nil {
		return nil, err
	}
	known, err := loadIdentities(ctx, q, userID, book.ID)
	if err != nil {
		return nil, err
	}
	report := &importReport{Book: book, Items: []importItem{}, Header: importHeader{
		header.FormatVersion, header.BookSHA256, orNull(header.BookTitle), orNull(header.ExportedBy), orNull(header.ExportedAt),
	}}
	invalid := file.Errors
	for _, item := range file.Items {
		for len(invalid) > 0 && invalid[0].Line < item.Line {
			report.add(statusFailed, *invalid[0])
			invalid = invalid[1:]
		}
		a := item.Annotation
		e := mdcodec.ItemError{Line: item.Line, Kind: a.Kind(), Page: a.PageNumber(), Preview: item.Preview()}
		if int64(e.Page) > book.PageCount {
			e.Reason = mdcodec.ReasonPageOutOfRange
			e.Message = fmt.Sprintf("Halaman %d di luar jangkauan (buku memiliki %d halaman).", e.Page, book.PageCount)
			report.add(statusFailed, e)
			continue
		}
		id := identityOf(a)
		if known[id] {
			e.Reason, e.Message = mdcodec.ReasonDuplicate, "Anotasi identik sudah ada."
			if e.Kind == mdcodec.KindBookmark {
				e.Message = "Bookmark di halaman ini sudah ada."
			}
			report.add(statusSkipped, e)
			continue
		}
		known[id] = true
		if err := store(book, a); err != nil {
			return nil, fmt.Errorf("store the item on line %d: %w", item.Line, err)
		}
		report.add(statusAdded, e)
	}
	for _, e := range invalid {
		report.add(statusFailed, *e)
	}
	return report, nil
}

// identity is a hash of what makes an annotation a duplicate of another one of
// the same user in the same book: testdata/annotations/README.md §1.3.
type identity [sha256.Size]byte

func newIdentity(kind mdcodec.Kind, page int64, texts ...string) (id identity) {
	h := sha256.New()
	fmt.Fprintf(h, "%s %d", kind, page)
	for _, t := range texts {
		t = mdcodec.NormalizeText(t) // the text in the database may have other line endings
		fmt.Fprintf(h, " %d ", len(t))
		_, _ = io.WriteString(h, t)
	}
	h.Sum(id[:0])
	return id
}

func identityOf(a mdcodec.Annotation) identity {
	page := int64(a.PageNumber())
	switch a := a.(type) {
	case mdcodec.Highlight:
		return newIdentity(a.Kind(), page, a.Quote, string(marshalRects(a.Rects)), a.Note)
	case mdcodec.PageNote:
		return newIdentity(a.Kind(), page, a.Body)
	default:
		return newIdentity(a.Kind(), page)
	}
}

// loadIdentities returns what the user already has in the book.
func loadIdentities(ctx context.Context, q db.Queryer, userID, bookID int64) (map[identity]bool, error) {
	known := map[identity]bool{}
	for _, stmt := range []string{
		"SELECT 'bookmark', page, '', '', '' FROM bookmarks WHERE user_id = ? AND book_id = ?",
		"SELECT 'page_note', page, body, '', '' FROM notes WHERE user_id = ? AND book_id = ? AND highlight_id IS NULL",
		`SELECT 'highlight', h.page, h.quote, h.rects, coalesce(n.body, '')
			FROM highlights h LEFT JOIN notes n ON n.highlight_id = h.id WHERE h.user_id = ? AND h.book_id = ?`,
	} {
		_, err := query(ctx, q, func(rows *sql.Rows) (_ struct{}, err error) {
			var kind mdcodec.Kind
			var page int64
			var text, rects, note string
			err = rows.Scan(&kind, &page, &text, &rects, &note)
			switch kind {
			case mdcodec.KindHighlight:
				known[newIdentity(kind, page, text, rects, note)] = true
			case mdcodec.KindPageNote:
				known[newIdentity(kind, page, text)] = true
			case mdcodec.KindBookmark:
				known[newIdentity(kind, page)] = true
			}
			return struct{}{}, err
		}, stmt, []any{userID, bookID})
		if err != nil {
			return nil, err
		}
	}
	return known, nil
}

// importer stores the new annotations of a file for a user. They are private,
// whatever the file says. Other writers wait meanwhile, so the full-text index
// is updated for all items together: one by one takes over 10 times as long.
type importer struct {
	tx                    *sql.Tx
	userID                int64
	now                   time.Time
	highlightIDs, noteIDs []int64 // not yet in the index
}

// store adds an item, or nothing if it fails.
func (im *importer) store(ctx context.Context, bookID int64, a mdcodec.Annotation) error {
	return db.Savepoint(ctx, im.tx, func() error {
		page := int64(a.PageNumber())
		switch a := a.(type) {
		case mdcodec.Bookmark:
			_, err := insert(ctx, im.tx, "INSERT INTO bookmarks (user_id, book_id, page, label, created_at) VALUES (?, ?, ?, ?, ?)",
				im.userID, bookID, page, a.Label, im.now)
			return err
		case mdcodec.PageNote:
			return im.storeNote(ctx, Note{BookID: bookID, Page: page, Body: a.Body})
		case mdcodec.Highlight:
			id, err := addHighlight(ctx, im.tx, Highlight{
				UserID: im.userID, BookID: bookID, Page: page, Color: a.Color, Quote: a.Quote, Rects: marshalRects(a.Rects),
			}, im.now)
			if err != nil {
				return err
			}
			im.highlightIDs = append(im.highlightIDs, id)
			if a.Note == "" {
				return nil
			}
			return im.storeNote(ctx, Note{BookID: bookID, HighlightID: &id, Page: page, Body: a.Note})
		}
		return fmt.Errorf("unknown annotation %T", a)
	})
}

func (im *importer) storeNote(ctx context.Context, n Note) error {
	n.UserID = im.userID
	id, err := addNote(ctx, im.tx, n, im.now)
	im.noteIDs = append(im.noteIDs, id)
	return err
}

// finish updates the full-text index. Without it nothing may be committed.
func (im *importer) finish(ctx context.Context) error {
	if err := db.HighlightsFTS.InsertAll(ctx, im.tx, im.highlightIDs); err != nil {
		return err
	}
	return db.NotesFTS.InsertAll(ctx, im.tx, im.noteIDs)
}

// ---- HTTP ----

func (h handlers) importFile(w http.ResponseWriter, r *http.Request) {
	dryRun, err := parseDryRun(r)
	if err != nil {
		h.respond(w, r, 0, nil, err)
		return
	}
	switch mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType {
	case "text/markdown", "text/plain":
	default:
		httpx.WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type harus text/markdown atau text/plain.")
		return
	}

	// A user sends one file at a time, and of all files one at a time is
	// processed: that takes up to 10 times its size in memory. A slow client only
	// holds up its own user.
	ctx := r.Context()
	release, err := h.imports.acquire(ctx, userID(r))
	if err != nil {
		h.respond(w, r, 0, nil, err)
		return
	}
	defer release()
	data, err := readFile(w, r)
	if err != nil {
		h.respond(w, r, 0, nil, err)
		return
	}
	report, err := h.runImport(ctx, userID(r), data, dryRun)
	h.respond(w, r, http.StatusOK, report, err)
}

func (h handlers) runImport(ctx context.Context, userID int64, data []byte, dryRun bool) (*importReport, error) {
	release, err := h.imports.acquire(ctx, everybody)
	if err != nil {
		return nil, err
	}
	defer release()
	file, err := mdcodec.Decode(data)
	if err != nil {
		return nil, err
	}
	var report *importReport
	if dryRun {
		err = h.view(ctx, func(q db.Queryer) error {
			report, err = merge(ctx, q, userID, file, func(BookRef, mdcodec.Annotation) error { return nil })
			return err
		})
	} else {
		err = h.writeAs(ctx, func(tx *sql.Tx) error {
			im := importer{tx: tx, userID: userID, now: h.now()}
			report, err = merge(ctx, tx, userID, file, func(b BookRef, a mdcodec.Annotation) error { return im.store(ctx, b.ID, a) })
			if err != nil {
				return err
			}
			return im.finish(ctx)
		})
	}
	if err != nil {
		return nil, err
	}
	report.DryRun = dryRun
	return report, nil
}

// parseDryRun is strict: a typo must not turn a preview into an import.
func parseDryRun(r *http.Request) (bool, error) {
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err == nil {
		switch v := values["dry_run"]; {
		case len(v) == 0, len(v) == 1 && v[0] == "false":
			return false, nil
		case len(v) == 1 && v[0] == "true":
			return true, nil
		}
	}
	return false, badRequestError("Parameter dry_run harus true atau false.")
}

// readFile reads the request body. It is mdcodec.ErrTooLarge if it has more than
// mdcodec.MaxBytes; if the header says so, nothing is read.
func readFile(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	if r.ContentLength > mdcodec.MaxBytes {
		return nil, mdcodec.ErrTooLarge
	}
	conn := http.NewResponseController(w)
	_ = conn.SetReadDeadline(time.Now().Add(bodyTimeout)) // not supported in tests
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, mdcodec.MaxBytes))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		return nil, mdcodec.ErrTooLarge
	case err != nil:
		return nil, badRequestError("File tidak diterima dengan lengkap. Coba lagi.")
	}
	// Else the request would be cancelled when the time is up.
	_ = conn.SetReadDeadline(time.Time{})
	return data, nil
}

func marshalRects(rects []mdcodec.Rect) json.RawMessage {
	b, err := json.Marshal(rects)
	if err != nil {
		panic(err) // the numbers are finite
	}
	return b
}

// respondFileError answers for a file that is rejected as a whole.
func respondFileError(w http.ResponseWriter, e *mdcodec.FileError) {
	switch {
	case errors.Is(e, mdcodec.ErrTooLarge):
		httpx.WriteErrorDetails(w, http.StatusRequestEntityTooLarge, e.Code, e.Message, map[string]int{"max_bytes": mdcodec.MaxBytes})
	case errors.Is(e, mdcodec.ErrUnsupportedVersion):
		httpx.WriteErrorDetails(w, http.StatusUnprocessableEntity, e.Code, e.Message, map[string]any{"found": e.Found, "supported": []int{mdcodec.FormatVersion}})
	case e.Line > 0:
		httpx.WriteErrorDetails(w, http.StatusUnprocessableEntity, e.Code, e.Message, map[string]int{"line": e.Line})
	default:
		httpx.WriteError(w, http.StatusUnprocessableEntity, e.Code, e.Message)
	}
}
