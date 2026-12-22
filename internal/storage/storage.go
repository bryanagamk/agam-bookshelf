// Package storage keeps PDFs and covers in an object store: Cloudflare R2 in
// production (NewR2) and a directory for development and tests (NewLocalFS).
// Both implementations pass the same contract test suite.
//
// Browsers transfer files directly with presigned URLs, so the bucket needs
// the CORS rules of deploy/r2-cors.json:
//
//	npx wrangler r2 bucket cors set <bucket> --file deploy/r2-cors.json
//
// It is an infrastructure package: it must not import feature packages.
package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"iter"
	"path"
	"regexp"
	"strings"
	"time"
)

// Errors returned by every implementation; test them with errors.Is.
var (
	ErrNotFound           = errors.New("storage: object not found")
	ErrInvalidKey         = errors.New("storage: invalid key")
	ErrInvalidRange       = errors.New("storage: range not satisfiable")
	ErrPreconditionFailed = errors.New("storage: object has changed")
	ErrSizeMismatch       = errors.New("storage: content does not match the declared size")
)

// DefaultPresignTTL is the URL lifetime promised by docs/api-conventions.md §8.
const DefaultPresignTTL = 15 * time.Minute

// maxPresignTTL is the limit of AWS Signature V4.
const maxPresignTTL = 7 * 24 * time.Hour

// Key prefixes, for List.
const (
	BooksPrefix   = "books/"
	CoversPrefix  = "covers/"
	UploadsPrefix = "uploads/" // objects of uploads that are not completed yet
)

// BookKey is the key of a book's PDF. id is a lower-case UUID; a malformed id
// makes the storage methods return ErrInvalidKey.
func BookKey(id string) string { return BooksPrefix + id + ".pdf" }

// CoverKey is the key of a cover image. See BookKey for id.
func CoverKey(id string) string { return CoversPrefix + id + ".jpg" }

// UploadPDFKey is where the browser PUTs the PDF of an upload session.
func UploadPDFKey(uploadID string) string { return UploadsPrefix + uploadID + ".pdf" }

// UploadCoverKey is where the browser PUTs the cover of an upload session.
func UploadCoverKey(uploadID string) string { return UploadsPrefix + uploadID + ".jpg" }

// Storage is an object store. Only keys built by the functions above are
// valid, and the key determines the content type (.pdf or .jpg). All methods
// are safe for concurrent use.
type Storage interface {
	// PresignPut returns a request that lets a browser upload the object. The
	// size is not limited: check it with Stat afterwards.
	PresignPut(ctx context.Context, key string, ttl time.Duration) (PresignedRequest, error)

	// PresignGet returns a GET request for the object; it supports Range. It
	// does not check that the object exists.
	PresignGet(ctx context.Context, key string, opts GetOptions) (PresignedRequest, error)

	// Open streams the object, or part of it. The caller must close Body. ctx
	// must stay alive until then.
	Open(ctx context.Context, key string, rng Range) (*Object, error)

	// Put streams exactly size bytes from r into the object, replacing it. On
	// error the previous object, if any, is unchanged. Prefer an r that is an
	// io.Seeker: only then can a failed request be retried.
	Put(ctx context.Context, key string, r io.Reader, size int64) error

	// Copy copies src to dst without transferring it through this process
	// (R2). If etag is not empty and src no longer has it, Copy fails with
	// ErrPreconditionFailed: a presigned PUT URL stays usable until it
	// expires, so an object that was checked may since have been replaced.
	Copy(ctx context.Context, src, dst, etag string) error

	// Delete removes the object. A missing object is not an error.
	Delete(ctx context.Context, key string) error

	// Stat describes the object without reading it.
	Stat(ctx context.Context, key string) (Info, error)

	// List yields the objects under one of the prefixes above, in key order.
	// Objects with a foreign name are skipped. It stops after an error.
	List(ctx context.Context, prefix string) iter.Seq2[Info, error]
}

// Info describes a stored object.
type Info struct {
	Key          string
	Size         int64
	ContentType  string
	ETag         string // opaque; changes when the content is replaced
	LastModified time.Time
}

// Object is an open object. Info.Size is the size of the whole object, also
// when only a range is read.
type Object struct {
	Info
	Body io.ReadCloser
}

// Range selects Length bytes from Offset. Length 0 means up to the end, so the
// zero Range is the whole object. A range that ends after the object is cut
// off; one that starts after it is ErrInvalidRange.
type Range struct {
	Offset int64
	Length int64
}

func (r Range) validate() error {
	if r.Offset < 0 || r.Length < 0 {
		return fmt.Errorf("%w: offset %d, length %d", ErrInvalidRange, r.Offset, r.Length)
	}
	return nil
}

// GetOptions configures PresignGet.
type GetOptions struct {
	TTL time.Duration
	// ContentDisposition is the complete response header, e.g.
	// `attachment; filename="Bumi Manusia.pdf"`. Empty means no header.
	ContentDisposition string
}

func (o GetOptions) validate() error {
	if strings.ContainsFunc(o.ContentDisposition, func(r rune) bool { return r < ' ' || r == 0x7f }) {
		return errors.New("storage: control character in Content-Disposition")
	}
	return validateTTL(o.TTL)
}

// PresignedRequest is a request that anyone can make until ExpiresAt. The
// client must send exactly Headers, which are part of the signature.
type PresignedRequest struct {
	URL       string
	Method    string
	Headers   map[string]string
	ExpiresAt time.Time // UTC, whole seconds
}

func validateTTL(ttl time.Duration) error {
	if ttl < time.Second || ttl > maxPresignTTL {
		return fmt.Errorf("storage: presign TTL %s is not between 1s and %s", ttl, maxPresignTTL)
	}
	return nil
}

const (
	uuidPattern = `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`

	typePDF  = "application/pdf"
	typeJPEG = "image/jpeg"
)

// The strict pattern also rules out path traversal.
var keyPattern = regexp.MustCompile(`\A(?:(?:books|uploads)/` + uuidPattern + `\.pdf|(?:covers|uploads)/` + uuidPattern + `\.jpg)\z`)

func validateKey(key string) error {
	if !keyPattern.MatchString(key) {
		return fmt.Errorf("%w: %q", ErrInvalidKey, key)
	}
	return nil
}

func validateCopy(src, dst string) error {
	if err := errors.Join(validateKey(src), validateKey(dst)); err != nil {
		return err
	}
	if src == dst || path.Ext(src) != path.Ext(dst) {
		return fmt.Errorf("%w: cannot copy %q to %q", ErrInvalidKey, src, dst)
	}
	return nil
}

func validatePrefix(prefix string) error {
	switch prefix {
	case BooksPrefix, CoversPrefix, UploadsPrefix:
		return nil
	}
	return fmt.Errorf("%w: prefix %q", ErrInvalidKey, prefix)
}

// contentType returns the type of a valid key.
func contentType(key string) string {
	if path.Ext(key) == ".jpg" {
		return typeJPEG
	}
	return typePDF
}

// sizedReader returns a reader over the same content that never completes
// unless r has exactly size bytes. The result is an io.Seeker if r is one, and
// never an io.Closer, so that HTTP clients cannot close the caller's file.
func sizedReader(r io.Reader, size int64) (io.Reader, error) {
	if size < 0 {
		return nil, fmt.Errorf("%w: negative size %d", ErrSizeMismatch, size)
	}
	if s, ok := r.(io.ReadSeeker); ok {
		start, err := s.Seek(0, io.SeekCurrent)
		if err != nil {
			return nil, err
		}
		end, err := s.Seek(0, io.SeekEnd)
		if err != nil {
			return nil, err
		}
		if _, err = s.Seek(start, io.SeekStart); err != nil {
			return nil, err
		}
		if end-start != size {
			return nil, fmt.Errorf("%w: got %d bytes, want %d", ErrSizeMismatch, end-start, size)
		}
		return struct{ io.ReadSeeker }{s}, nil
	}
	e := &exactReader{r: r, remaining: size}
	if size == 0 {
		// HTTP clients do not read a body of length 0, so check it here.
		if err := e.expectEOF(); err != nil {
			return nil, err
		}
		return bytes.NewReader(nil), nil
	}
	return e, nil
}

// exactReader fails if r does not have exactly the expected number of bytes.
// It withholds the last bytes until it knows that nothing follows; otherwise a
// server could already have accepted a truncated object.
type exactReader struct {
	r         io.Reader
	remaining int64
	err       error // sticky
}

func (e *exactReader) Read(p []byte) (int, error) {
	if e.err != nil {
		return 0, e.err
	}
	if len(p) == 0 {
		return 0, nil
	}
	if int64(len(p)) > e.remaining {
		p = p[:e.remaining]
	}
	n, err := e.r.Read(p)
	e.remaining -= int64(n)
	switch {
	case e.remaining == 0:
		if err == nil {
			err = e.expectEOF()
		}
		if err != nil && !errors.Is(err, io.EOF) {
			n = 0
		} else {
			err = io.EOF
		}
	case errors.Is(err, io.EOF):
		err = fmt.Errorf("%w: %d bytes missing", ErrSizeMismatch, e.remaining)
	}
	e.err = err
	return n, err
}

func (e *exactReader) expectEOF() error {
	var b [1]byte
	n, err := io.ReadFull(e.r, b[:])
	if n > 0 {
		return fmt.Errorf("%w: more bytes than declared", ErrSizeMismatch)
	}
	if !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}
