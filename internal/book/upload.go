package book

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// An upload session (table uploads) names all of its objects: the browser PUTs
// uploads/{id}.pdf and .jpg, and the book gets books/{id}.pdf and covers/{id}.jpg.
// Therefore nothing is lost track of when the server stops at any point: until
// the transaction that ends the session, a new attempt writes the same objects,
// and that transaction records all those that the book does not use for deletion.

const (
	uploadLifetime  = 24 * time.Hour // of a session, API contract
	uploadsPerMin   = 30             // createUpload and completeUpload together
	minFilename     = 5
	maxFilename     = 255
	maxUploadCreate = 8 << 10 // bytes of JSON
)

var pdfName = regexp.MustCompile(`\.[pP][dD][fF]$`)

// uploadCreate is the schema UploadCreate of the API contract.
type uploadCreate struct {
	Filename  *string `json:"filename"`
	SizeBytes *int64  `json:"size_bytes"`
	Cover     *struct {
		SizeBytes *int64 `json:"size_bytes"`
	} `json:"cover"`
}

func (u *uploadCreate) check() invalidFields {
	invalid := invalidFields{}
	size := func(field string, n *int64) {
		switch {
		case n == nil:
			invalid[field] = "wajib diisi"
		case *n < 1:
			invalid[field] = "harus lebih dari 0"
		}
	}
	size("size_bytes", u.SizeBytes)
	if u.Cover != nil {
		size("cover.size_bytes", u.Cover.SizeBytes)
	}
	if u.Filename == nil {
		invalid["filename"] = "wajib diisi"
	} else if n := utf8.RuneCountInString(*u.Filename); n < minFilename || n > maxFilename {
		invalid["filename"] = fmt.Sprintf("harus %d sampai %d karakter", minFilename, maxFilename)
	} else if !pdfName.MatchString(*u.Filename) {
		invalid["filename"] = "harus berekstensi .pdf"
	}
	return invalid
}

type presignedPut struct {
	URL       string            `json:"url"`
	Method    string            `json:"method"`
	Headers   map[string]string `json:"headers"`
	ExpiresAt time.Time         `json:"expires_at"`
}

// uploadSession is the schema UploadSession of the API contract.
type uploadSession struct {
	UploadID  string        `json:"upload_id"`
	PDF       *presignedPut `json:"pdf"`
	Cover     *presignedPut `json:"cover"`
	ExpiresAt time.Time     `json:"expires_at"`
}

func (h *handlers) createUpload(w http.ResponseWriter, r *http.Request) {
	var u uploadCreate
	if !httpx.DecodeJSON(w, r, maxUploadCreate, &u) {
		return
	}
	if invalid := u.check(); len(invalid) > 0 {
		h.writeError(w, r, invalid)
		return
	}
	if limit := h.Config.MaxUploadBytes(); *u.SizeBytes > limit {
		writeTooLarge(w, "file", limit)
		return
	}
	if u.Cover != nil && *u.Cover.SizeBytes > MaxCoverBytes {
		writeTooLarge(w, "cover", MaxCoverBytes)
		return
	}

	ctx := r.Context()
	id := uuid.NewString()
	s := uploadSession{UploadID: id, ExpiresAt: time.Now().Add(uploadLifetime).UTC().Truncate(time.Second)}
	var err error
	if s.PDF, err = h.presignPut(ctx, storage.UploadPDFKey(id)); err == nil && u.Cover != nil {
		s.Cover, err = h.presignPut(ctx, storage.UploadCoverKey(id))
	}
	if err != nil {
		httpx.WriteInternalError(w, r, h.Logger, err)
		return
	}
	user, _ := auth.CurrentUser(ctx)
	err = h.DB.Write(ctx, func(tx *sql.Tx) error {
		if err := auth.CheckUser(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO uploads (id, user_id, filename, has_cover, expires_at) VALUES (?, ?, ?, ?, ?)",
			id, user.ID, *u.Filename, u.Cover != nil, s.ExpiresAt)
		return err
	})
	if errors.Is(err, auth.ErrNoUser) {
		auth.WriteUnauthorized(w)
		return
	}
	if err != nil {
		httpx.WriteInternalError(w, r, h.Logger, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store") // the URLs are secrets
	httpx.WriteJSON(w, http.StatusCreated, s)
}

func (h *handlers) presignPut(ctx context.Context, key string) (*presignedPut, error) {
	p, err := h.Storage.PresignPut(ctx, key, storage.DefaultPresignTTL)
	return &presignedPut{p.URL, p.Method, p.Headers, p.ExpiresAt}, err
}

func writeTooLarge(w http.ResponseWriter, what string, limit int64) {
	httpx.WriteErrorDetails(w, http.StatusRequestEntityTooLarge, "payload_too_large",
		fmt.Sprintf("Ukuran %s melebihi batas %d MB.", what, limit>>20), map[string]int64{"max_bytes": limit})
}
