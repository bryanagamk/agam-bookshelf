package book

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/enrich"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/pdfmeta"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

const (
	// maxAttempts limits extractions that ran out of time or memory, or during
	// which the server died. After that the file counts as too complex.
	maxAttempts = 3

	// processTimeout ends an upload whose storage connection hangs; all others
	// wait for it.
	processTimeout = 10 * time.Minute
)

// processing is held while an upload is processed, so that one PDF at a time
// takes memory and disk space, and while sessions are expired, so that this does
// not happen to the one that is being processed.
var processing = make(chan struct{}, 1)

// yield is received from by a holder of processing that gives up its turn as soon as
// somebody else waits, see downloadUnlessUpload.
var yield = make(chan struct{})

// extractPDF is a variable for tests.
var extractPDF = pdfmeta.Extract

func lockProcessing(ctx context.Context) (unlock func(), err error) {
	for {
		select {
		case processing <- struct{}{}:
			return func() { <-processing }, nil
		case yield <- struct{}{}: // soon it is free
		case <-ctx.Done():
			return nil, context.Cause(ctx)
		}
	}
}

// uploadResult is the schema UploadResult of the API contract.
type uploadResult struct {
	UploadID       string       `json:"upload_id"`
	Status         string       `json:"status"`
	Book           catalog.Book `json:"book"`
	ExistingBookID *int64       `json:"existing_book_id"`
	CoverStatus    string       `json:"cover_status"`
	// InfoSource is the provider whose info the book has, or nil.
	InfoSource *enrich.Source `json:"info_source"`

	filename string
}

const (
	statusCreated   = "created"
	statusDuplicate = "skipped_duplicate"

	coverOK      = "ok"
	coverMissing = "missing"
	coverInvalid = "invalid"
)

// refusal is an answer other than 200 to completeUpload. If final, the file can
// never be accepted, and the session ends.
type refusal struct {
	final         bool
	status        int
	code, message string
	maxBytes      int64 // for 413
}

func (r *refusal) Error() string { return "upload refused: " + r.code }

var (
	errUploadGone       = &refusal{status: http.StatusNotFound, code: "not_found", message: "Sesi upload tidak ditemukan atau sudah berakhir."}
	errUploadIncomplete = &refusal{status: http.StatusConflict, code: "upload_incomplete", message: "File PDF belum selesai diunggah."}
	errUploadChanged    = &refusal{status: http.StatusConflict, code: "upload_incomplete", message: "File PDF diunggah ulang saat sedang diproses. Coba lagi."}
	errInvalidPDF       = &refusal{final: true, status: http.StatusUnprocessableEntity, code: "invalid_pdf", message: "File bukan PDF yang valid."}
	errPasswordNeeded   = &refusal{final: true, status: http.StatusUnprocessableEntity, code: "password_protected", message: "PDF dilindungi password dan tidak dapat diunggah."}
	// The file is a private book of somebody else. The message must not tell which.
	errHiddenDuplicate = &refusal{final: true, status: http.StatusUnprocessableEntity, code: "duplicate_hidden", message: "File ini sudah ada di perpustakaan, tetapi tidak bisa ditampilkan untuk Anda. Hubungi admin bila Anda membutuhkannya."}
	errTooComplex      = &refusal{final: true, status: http.StatusUnprocessableEntity, code: "pdf_too_complex", message: "PDF terlalu rumit untuk diproses karena jumlah halaman atau objek di dalamnya melebihi batas."}
)

func (h *handlers) completeUpload(w http.ResponseWriter, r *http.Request) {
	firstPage, ok := h.uploadHints(w, r)
	if !ok {
		return
	}
	user, _ := auth.CurrentUser(r.Context())
	result, err := h.process(r.Context(), user.ID, chi.URLParam(r, "uploadId"))
	if err == nil && result.Status == statusCreated {
		// Not in process, so that the next upload need not wait for the providers.
		h.autofill(r.Context(), user.ID, result.filename, firstPage, &result)
	}

	if err == nil && result.Status == statusCreated {
		audit.Log(r.Context(), h.Logger, "create_book", "book_id", result.Book.ID)
	}
	var refused *refusal
	if err == nil || errors.As(err, &refused) && refused.final {
		h.purge(r.Context()) // the session has ended
	}
	switch {
	case err == nil:
		httpx.WriteJSON(w, http.StatusOK, result)
	case refused == nil:
		httpx.WriteInternalError(w, r, h.Logger, err)
	case refused.maxBytes > 0:
		writeTooLarge(w, "file", refused.maxBytes)
	default:
		httpx.WriteError(w, refused.status, refused.code, refused.message)
	}
}

const (
	maxFirstPage      = 20_000    // characters
	maxUploadComplete = 256 << 10 // bytes; escaped, a character can take 12
)

// uploadHints reads the optional body, schema UploadComplete of the API contract.
// It writes the error response and returns false if that is not acceptable. Pages
// are not read on the server, see package pdfmeta, but the browser has the first
// one open for the cover.
func (h *handlers) uploadHints(w http.ResponseWriter, r *http.Request) (firstPage string, ok bool) {
	if r.ContentLength == 0 {
		return "", true
	}
	var body struct {
		FirstPageText *string `json:"first_page_text"`
	}
	if !httpx.DecodeJSON(w, r, maxUploadComplete, &body) {
		return "", false
	}
	if body.FirstPageText == nil {
		return "", true
	}
	if utf8.RuneCountInString(*body.FirstPageText) > maxFirstPage {
		httpx.WriteValidationError(w, map[string]string{"first_page_text": fmt.Sprintf("maksimal %d karakter", maxFirstPage)})
		return "", false
	}
	return *body.FirstPageText, true
}

// upload is an upload session that is being processed.
type upload struct {
	id       string
	userID   int64
	filename string
	hasCover bool
	private  bool // whether the new book is
	attempts int
}

// process completes an upload. A final *refusal means that the session has
// ended without a book; after any other error it still exists.
func (h *handlers) process(ctx context.Context, userID int64, id string) (uploadResult, error) {
	unlock, err := lockProcessing(ctx)
	if err != nil {
		return uploadResult{}, err
	}
	defer unlock()
	ctx, cancel := context.WithTimeoutCause(ctx, processTimeout, errors.New("processing the upload took too long"))
	defer cancel()

	u := upload{id: id, userID: userID}
	err = h.DB.Read().QueryRowContext(ctx, "SELECT filename, has_cover, is_private, attempts FROM uploads WHERE id = ? AND user_id = ? AND expires_at > ?", id, userID, time.Now()).
		Scan(&u.filename, &u.hasCover, &u.private, &u.attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return uploadResult{}, errUploadGone
	}
	if err != nil {
		return uploadResult{}, err
	}

	result, err := h.processUpload(ctx, u)
	var refused *refusal
	if errors.As(err, &refused) && refused.final {
		if err := h.DB.Write(ctx, func(tx *sql.Tx) error { return endUpload(ctx, tx, id) }); err != nil {
			return uploadResult{}, err
		}
	}
	return result, err
}

func (h *handlers) processUpload(ctx context.Context, u upload) (uploadResult, error) {
	meta, etag, err := h.inspect(ctx, u)
	if err != nil {
		return uploadResult{}, err
	}
	cover, coverStatus, err := h.uploadedCover(ctx, u)
	if err != nil {
		return uploadResult{}, err
	}

	// Copying cannot happen inside the transaction, and would be a waste for a
	// duplicate.
	existing, err := bookByHash(ctx, h.DB.Read(), access.Viewer(u.userID), meta.SHA256)
	if err != nil {
		return uploadResult{}, err
	}
	var pdfKey, coverKey string
	if existing == 0 {
		id := uuid.NewString()
		pdfKey = storage.BookKey(id)
		if cover != nil {
			coverKey = storage.CoverKey(id)
		}
	}
	result, err := h.saveUpload(ctx, u, meta, etag, cover, pdfKey, coverKey)
	if err != nil || result.Status != statusCreated {
		h.discard(ctx, pdfKey, coverKey)
	}
	result.CoverStatus, result.filename = coverStatus, u.filename
	return result, err
}

// saveUpload stores the files under the keys, unless pdfKey is empty because the
// file is a duplicate, and ends the session.
func (h *handlers) saveUpload(ctx context.Context, u upload, meta pdfmeta.Metadata, etag string, cover []byte, pdfKey, coverKey string) (uploadResult, error) {
	if coverKey != "" {
		if err := h.Storage.Put(ctx, coverKey, bytes.NewReader(cover), int64(len(cover))); err != nil {
			return uploadResult{}, err
		}
	}
	if pdfKey != "" {
		err := h.Storage.Copy(ctx, storage.UploadPDFKey(u.id), pdfKey, etag)
		if errors.Is(err, storage.ErrPreconditionFailed) || errors.Is(err, storage.ErrNotFound) {
			return uploadResult{}, errUploadChanged
		}
		if err != nil {
			return uploadResult{}, err
		}
	}

	result := uploadResult{UploadID: u.id}
	err := h.DB.Write(ctx, func(tx *sql.Tx) error {
		if err := endUpload(ctx, tx, u.id); err != nil {
			return err
		}
		// No other transaction can write between this check and the insert, so
		// the UNIQUE constraint on the hash is never violated.
		bookID, err := bookByHash(ctx, tx, access.Viewer(u.userID), meta.SHA256)
		switch {
		case err != nil:
			return err
		case bookID != 0:
			result.Status, result.ExistingBookID = statusDuplicate, &bookID
		case pdfKey == "":
			return errors.New("the book with the same file was deleted during the upload")
		default:
			result.Status = statusCreated
			if bookID, err = insertBook(ctx, tx, u, meta, pdfKey, coverKey); err != nil {
				return err
			}
		}
		cards, err := catalog.Books(ctx, tx, access.Viewer(u.userID), u.userID, []int64{bookID})
		if err != nil {
			return err
		}
		if len(cards) != 1 {
			return fmt.Errorf("book %d is missing", bookID)
		}
		result.Book = cards[0]
		return nil
	})
	return result, err
}

// bookByHash returns 0 if no book has the file, and errHiddenDuplicate if one has
// that the viewer may not see.
func bookByHash(ctx context.Context, q db.Queryer, viewer access.Viewer, sha256 string) (id int64, err error) {
	var visible bool
	err = q.QueryRowContext(ctx, "SELECT b.id, "+access.Visible(viewer, "b.id")+" FROM books b WHERE b.file_sha256 = ?", sha256).Scan(&id, &visible)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return 0, nil
	case err != nil:
		return 0, err
	case !visible:
		return 0, errHiddenDuplicate
	}
	return id, nil
}

// endUpload deletes the session and has the objects that the browser uploaded
// deleted. It must not touch books/ and covers/, see the rule in cleanup.go.
func endUpload(ctx context.Context, tx *sql.Tx, id string) error {
	res, err := tx.ExecContext(ctx, "DELETE FROM uploads WHERE id = ?", id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return errors.Join(err, errUploadGone) // another server process ended it
	}
	return DeleteLater(ctx, tx, storage.UploadPDFKey(id), storage.UploadCoverKey(id))
}

// inspect downloads and reads the PDF. etag identifies the content that was read.
func (h *handlers) inspect(ctx context.Context, u upload) (meta pdfmeta.Metadata, etag string, err error) {
	if u.attempts >= maxAttempts {
		return meta, "", errTooComplex
	}
	f, etag, err := h.download(ctx, storage.UploadPDFKey(u.id))
	if errors.Is(err, storage.ErrNotFound) {
		err = errUploadIncomplete
	}
	if err != nil {
		return meta, "", err
	}
	defer f.close()

	// Counted beforehand, in case this file makes the system kill the server.
	if err := h.setAttempts(ctx, u.id, u.attempts+1); err != nil {
		return meta, "", err
	}
	meta, err = extractPDF(ctx, f, u.filename)
	if errors.Is(err, pdfmeta.ErrResourceLimit) {
		if u.attempts+1 >= maxAttempts {
			h.Logger.WarnContext(ctx, "upload refused after repeated attempts", "upload_id", u.id, "err", err)
			err = errTooComplex
		}
		return meta, "", err
	}
	if err := h.setAttempts(context.WithoutCancel(ctx), u.id, u.attempts); err != nil {
		return meta, "", err
	}
	switch {
	case errors.Is(err, pdfmeta.ErrInvalidPDF):
		err = errInvalidPDF
	case errors.Is(err, pdfmeta.ErrPasswordRequired):
		err = errPasswordNeeded
	case errors.Is(err, pdfmeta.ErrTooComplex):
		err = errTooComplex
	}
	return meta, etag, err
}

func (h *handlers) setAttempts(ctx context.Context, id string, n int) error {
	return h.DB.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE uploads SET attempts = ? WHERE id = ?", n, id)
		return err
	})
}

// tempFile is a file that no longer has a name where the system allows that, so
// that it disappears even if the server is killed.
type tempFile struct{ *os.File }

func newTempFile() (tempFile, error) {
	f, err := os.CreateTemp("", "agam-upload-*.pdf")
	if err == nil {
		_ = os.Remove(f.Name())
	}
	return tempFile{f}, err
}

func (f tempFile) close() {
	_ = f.Close()
	_ = os.Remove(f.Name()) // fails if it already has no name
}

// download copies the PDF to a temporary file: the storage cannot seek,
// and it is too large for memory. Size and ETag come from the same response as
// the content. Unlike Stat, Open also tells a missing object from a missing
// bucket.
func (h *handlers) download(ctx context.Context, key string) (_ tempFile, etag string, err error) {
	object, err := h.Storage.Open(ctx, key, storage.Range{})
	if err != nil {
		return tempFile{}, "", err
	}
	defer func() { _ = object.Body.Close() }()
	if limit := h.Config.MaxUploadBytes(); object.Size > limit {
		return tempFile{}, "", &refusal{final: true, code: "payload_too_large", maxBytes: limit}
	}
	f, err := newTempFile()
	if err != nil {
		return tempFile{}, "", err
	}
	n, err := io.Copy(f, io.LimitReader(object.Body, object.Size+1))
	if err == nil && n != object.Size {
		err = fmt.Errorf("got %d bytes of %d", n, object.Size)
	}
	if err != nil {
		f.close()
		return tempFile{}, "", fmt.Errorf("download %s: %w", key, err)
	}
	return f, object.ETag, nil
}

// uploadedCover returns the cover if it is usable, and its status. An error only
// means that the storage failed.
func (h *handlers) uploadedCover(ctx context.Context, u upload) (data []byte, status string, err error) {
	if !u.hasCover {
		return nil, coverMissing, nil
	}
	object, err := h.Storage.Open(ctx, storage.UploadCoverKey(u.id), storage.Range{})
	if errors.Is(err, storage.ErrNotFound) {
		return nil, coverMissing, nil
	}
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = object.Body.Close() }()
	if object.Size > MaxCoverBytes {
		return nil, coverInvalid, nil
	}
	data, err = io.ReadAll(io.LimitReader(object.Body, MaxCoverBytes))
	if err != nil {
		return nil, "", fmt.Errorf("download cover: %w", err)
	}
	if err := CheckCover(data); err != nil {
		h.Logger.InfoContext(ctx, "uploaded cover is not usable", "upload_id", u.id, "err", err)
		return nil, coverInvalid, nil
	}
	return data, coverOK, nil
}

// defaultLanguage is that of the column books.language.
const defaultLanguage = "id"

// imprint returns the publisher, year and series of the PDF. What cannot be saved is
// left out, but Publisher and Series.value are never nil.
func imprint(meta pdfmeta.Metadata) (u update) {
	line := func(s string) *string {
		if s = textline.Repair(s); textline.Clean(&s, 0, maxName) != "" {
			s = ""
		}
		return &s
	}
	u.Publisher = line(meta.Publisher)
	if year := int64(meta.PublishedYear); year > 0 && year <= maxYear {
		u.PublishedYear = nullable[int64]{set: true, value: &year}
	}
	u.Series = nullable[string]{set: true, value: line(meta.Series)}
	// As in update.apply, only a book in a series has a number.
	if n := meta.SeriesIndex; *u.Series.value != "" && n != nil && *n >= 0 && !math.IsInf(*n, 0) {
		u.SeriesIndex = nullable[float64]{set: true, value: n}
	}
	return u
}

// insertBook adds the book described by the PDF. Its keywords become tags.
func insertBook(ctx context.Context, tx *sql.Tx, up upload, meta pdfmeta.Metadata, pdfKey, coverKey string) (id int64, err error) {
	// Nobody sees an error about these: save what can be saved.
	meta.Title = textline.Repair(meta.Title)
	for _, names := range [][]string{meta.Authors, meta.Keywords} {
		for i := range names {
			names[i] = textline.Repair(names[i])
		}
	}
	unusable := func(name string) bool { return textline.Clean(&name, 1, maxName) != "" }
	meta.Authors = slices.DeleteFunc(meta.Authors, unusable)
	meta.Keywords = slices.DeleteFunc(meta.Keywords, unusable)
	if textline.Clean(&meta.Title, 1, maxTitle) != "" {
		meta.Title = pdfmeta.FallbackTitle
	}
	u := imprint(meta)
	u.Title, u.Description, u.Authors, u.Tags = &meta.Title, &meta.Subject, &meta.Authors, &meta.Keywords
	if !languagePattern.MatchString(meta.Language) {
		meta.Language = defaultLanguage
	}
	u.Language = &meta.Language
	if invalid := u.clean(); len(invalid) > 0 {
		return 0, fmt.Errorf("unusable metadata: %v", map[string]string(invalid))
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO books (title, description, storage_key, file_size_bytes, file_sha256, page_count, cover_key, authors_text, tags_text, uploaded_by, is_private,
			publisher, published_year, series, series_index, language)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		*u.Title, *u.Description, pdfKey, meta.Size, meta.SHA256, meta.PageCount, coverKey, strings.Join(*u.Authors, ", "), strings.Join(*u.Tags, ", "), up.userID, up.private,
		*u.Publisher, u.PublishedYear.value, *u.Series.value, u.SeriesIndex.value, *u.Language)
	if err != nil {
		return 0, err
	}
	if id, err = res.LastInsertId(); err != nil {
		return 0, err
	}
	if err := authors.replace(ctx, tx, id, *u.Authors); err != nil {
		return 0, err
	}
	if err := tags.replace(ctx, tx, id, *u.Tags); err != nil {
		return 0, err
	}
	return id, db.BooksFTS.Insert(ctx, tx, id)
}
