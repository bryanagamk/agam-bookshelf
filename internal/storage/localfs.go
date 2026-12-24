package storage

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"iter"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// LocalFSPath is where the dev server mounts LocalFS.Handler.
const LocalFSPath = "/_storage"

// LocalFSOptions configures NewLocalFS.
type LocalFSOptions struct {
	// Dir is the storage directory; it is created if necessary.
	Dir string
	// BaseURL is the public URL at which Handler is mounted, for example
	// http://localhost:8080/_storage. Presigned URLs start with it.
	BaseURL string
	// Secret signs presigned URLs. If empty, a random secret is used and URLs
	// stop working when the process ends.
	Secret []byte
	// AllowedOrigins may use presigned URLs from a browser (CORS), like the
	// origins in deploy/r2-cors.json.
	AllowedOrigins []string
}

// LocalFS stores objects as files, for development and tests. Its presigned
// URLs are served by Handler and behave like those of R2.
type LocalFS struct {
	root    *os.Root // refuses paths and symlinks that leave the directory
	base    *url.URL
	secret  []byte
	origins []string
}

var _ Storage = (*LocalFS)(nil)

// tmpDir holds unfinished writes. It is not a valid key prefix.
const tmpDir = ".tmp"

// NewLocalFS opens the storage directory. Close releases it.
func NewLocalFS(o LocalFSOptions) (*LocalFS, error) {
	base, err := url.Parse(strings.TrimRight(o.BaseURL, "/"))
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Host == "" ||
		base.RawQuery != "" || base.Fragment != "" {
		return nil, fmt.Errorf("storage: base URL %q must be an http(s) URL without query", o.BaseURL)
	}
	if o.Dir == "" {
		return nil, errors.New("storage: directory is required")
	}
	secret := slices.Clone(o.Secret)
	if len(secret) == 0 {
		secret = []byte(rand.Text())
	}
	if err := os.MkdirAll(o.Dir, 0o750); err != nil {
		return nil, fmt.Errorf("storage: %w", err)
	}
	root, err := os.OpenRoot(o.Dir)
	if err != nil {
		return nil, fmt.Errorf("storage: %w", err)
	}
	for _, dir := range []string{BooksPrefix, CoversPrefix, UploadsPrefix, tmpDir} {
		if err := root.MkdirAll(strings.TrimSuffix(dir, "/"), 0o750); err != nil {
			_ = root.Close()
			return nil, fmt.Errorf("storage: %w", err)
		}
	}
	return &LocalFS{root: root, base: base, secret: secret, origins: slices.Clone(o.AllowedOrigins)}, nil
}

// Close releases the directory. Open objects stay readable.
func (l *LocalFS) Close() error { return l.root.Close() }

// Origin is the origin of the presigned URLs.
func (l *LocalFS) Origin() string { return l.base.Scheme + "://" + l.base.Host }

// Query parameters of presigned URLs.
const (
	paramExpires     = "expires"
	paramDisposition = "disposition"
	paramSignature   = "signature"
)

// PresignPut implements Storage.
func (l *LocalFS) PresignPut(ctx context.Context, key string, ttl time.Duration) (PresignedRequest, error) {
	if err := errors.Join(ctx.Err(), validateKey(key), validateTTL(ttl)); err != nil {
		return PresignedRequest{}, err
	}
	req := l.presign(http.MethodPut, key, ttl, url.Values{})
	req.Headers["Content-Type"] = contentType(key)
	return req, nil
}

// PresignGet implements Storage.
func (l *LocalFS) PresignGet(ctx context.Context, key string, opts GetOptions) (PresignedRequest, error) {
	if err := errors.Join(ctx.Err(), validateKey(key), opts.validate()); err != nil {
		return PresignedRequest{}, err
	}
	query := url.Values{}
	if opts.ContentDisposition != "" {
		query.Set(paramDisposition, opts.ContentDisposition)
	}
	return l.presign(http.MethodGet, key, opts.TTL, query), nil
}

func (l *LocalFS) presign(method, key string, ttl time.Duration, query url.Values) PresignedRequest {
	expires := expiry(ttl)
	query.Set(paramExpires, strconv.FormatInt(expires.Unix(), 10))
	query.Set(paramSignature, l.sign(method, key, query))
	u := l.base.JoinPath(key)
	u.RawQuery = query.Encode()
	return PresignedRequest{URL: u.String(), Method: method, Headers: map[string]string{}, ExpiresAt: expires}
}

// sign covers the method, the key and all query parameters.
func (l *LocalFS) sign(method, key string, query url.Values) string {
	mac := hmac.New(sha256.New, l.secret)
	_, _ = fmt.Fprintf(mac, "%s\n%s\n%s", method, key, query.Encode())
	return hex.EncodeToString(mac.Sum(nil))
}

// Handler serves the presigned URLs. Mount it at the path of BaseURL without
// stripping the prefix, and only where LocalFS is used.
func (l *LocalFS) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		l.setCORS(w, r)
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		key, ok := strings.CutPrefix(r.URL.Path, l.base.Path+"/")
		if !ok || validateKey(key) != nil {
			httpx.WriteError(w, http.StatusNotFound, "not_found", "Objek tidak ditemukan.")
			return
		}
		query := r.URL.Query()
		signature := query.Get(paramSignature)
		query.Del(paramSignature)
		if !hmac.Equal([]byte(signature), []byte(l.sign(r.Method, key, query))) {
			httpx.WriteError(w, http.StatusForbidden, "forbidden", "Tanda tangan URL tidak valid.")
			return
		}
		expires, err := strconv.ParseInt(query.Get(paramExpires), 10, 64)
		if err != nil || time.Now().Unix() >= expires {
			httpx.WriteError(w, http.StatusForbidden, "forbidden", "URL sudah kedaluwarsa.")
			return
		}
		// The signature allows no other method than these two.
		if r.Method == http.MethodPut {
			l.servePut(w, r, key)
		} else {
			l.serveGet(w, r, key, query.Get(paramDisposition))
		}
	})
}

func (l *LocalFS) setCORS(w http.ResponseWriter, r *http.Request) {
	w.Header().Add("Vary", "Origin")
	origin := r.Header.Get("Origin")
	if !slices.Contains(l.origins, origin) {
		return
	}
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", origin)
	h.Set("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range")
	if r.Method == http.MethodOptions {
		h.Set("Access-Control-Allow-Methods", "GET, HEAD, PUT")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Range")
		h.Set("Access-Control-Max-Age", "3600")
	}
}

func (l *LocalFS) servePut(w http.ResponseWriter, r *http.Request, key string) {
	if r.Header.Get("Content-Type") != contentType(key) {
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Content-Type tidak sesuai dengan tanda tangan URL.")
		return
	}
	if r.ContentLength < 0 {
		httpx.WriteError(w, http.StatusLengthRequired, "bad_request", "Content-Length wajib diisi.")
		return
	}
	if err := l.Put(r.Context(), key, r.Body, r.ContentLength); err != nil {
		l.writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (l *LocalFS) serveGet(w http.ResponseWriter, r *http.Request, key, disposition string) {
	f, info, err := l.open(key)
	if err != nil {
		l.writeError(w, err)
		return
	}
	defer func() { _ = f.Close() }()
	h := w.Header()
	h.Set("Content-Type", info.ContentType)
	h.Set("ETag", info.ETag)
	h.Set("X-Content-Type-Options", "nosniff")
	if disposition != "" {
		h.Set("Content-Disposition", disposition)
	}
	http.ServeContent(w, r, "", info.LastModified, f)
}

func (l *LocalFS) writeError(w http.ResponseWriter, err error) {
	if errors.Is(err, ErrNotFound) {
		httpx.WriteError(w, http.StatusNotFound, "not_found", "Objek tidak ditemukan.")
		return
	}
	httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "Terjadi kesalahan pada penyimpanan lokal.")
}

// Open implements Storage.
func (l *LocalFS) Open(ctx context.Context, key string, rng Range) (*Object, error) {
	if err := errors.Join(ctx.Err(), validateKey(key), rng.validate()); err != nil {
		return nil, err
	}
	f, info, err := l.open(key)
	if err != nil {
		return nil, err
	}
	length := info.Size
	if rng != (Range{}) {
		if rng.Offset >= info.Size {
			_ = f.Close()
			return nil, fmt.Errorf("storage: open %s: %w", key, ErrInvalidRange)
		}
		length = info.Size - rng.Offset
		if rng.Length > 0 {
			length = min(length, rng.Length)
		}
	}
	return &Object{Info: info, Body: struct {
		io.Reader
		io.Closer
	}{&ctxReader{ctx, io.NewSectionReader(f, rng.Offset, length)}, f}}, nil
}

func (l *LocalFS) open(key string) (*os.File, Info, error) {
	f, err := l.root.Open(key)
	if err != nil {
		return nil, Info{}, fsError("open", key, err)
	}
	fi, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, Info{}, fsError("open", key, err)
	}
	return f, fileInfo(key, fi), nil
}

// Put implements Storage.
func (l *LocalFS) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	if err := validateKey(key); err != nil {
		return err
	}
	body, err := sizedReader(r, size)
	if err != nil {
		return err
	}
	return l.write(ctx, key, body)
}

// write replaces the file atomically, so readers never see a partial object.
func (l *LocalFS) write(ctx context.Context, key string, r io.Reader) (err error) {
	tmp := tmpDir + "/" + rand.Text()
	f, err := l.root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fsError("write", key, err)
	}
	defer func() {
		if err != nil {
			_ = f.Close()
			_ = l.root.Remove(tmp)
			err = fsError("write", key, err)
		}
	}()
	if _, err = io.Copy(f, &ctxReader{ctx, r}); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	// The kernel clock is too coarse to tell two quick writes apart, and the
	// ETag depends on the modification time.
	now := time.Now()
	if err = l.root.Chtimes(tmp, now, now); err != nil {
		return err
	}
	return l.root.Rename(tmp, key)
}

// Copy implements Storage.
func (l *LocalFS) Copy(ctx context.Context, src, dst, etag string) error {
	if err := validateCopy(src, dst); err != nil {
		return err
	}
	f, info, err := l.open(src)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	if etag != "" && etag != info.ETag {
		return fmt.Errorf("storage: copy %s: %w", src, ErrPreconditionFailed)
	}
	return l.write(ctx, dst, f)
}

// Delete implements Storage.
func (l *LocalFS) Delete(ctx context.Context, key string) error {
	if err := errors.Join(ctx.Err(), validateKey(key)); err != nil {
		return err
	}
	if err := l.root.Remove(key); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fsError("delete", key, err)
	}
	return nil
}

// Stat implements Storage.
func (l *LocalFS) Stat(ctx context.Context, key string) (Info, error) {
	if err := errors.Join(ctx.Err(), validateKey(key)); err != nil {
		return Info{}, err
	}
	fi, err := l.root.Stat(key)
	if err != nil {
		return Info{}, fsError("stat", key, err)
	}
	return fileInfo(key, fi), nil
}

// List implements Storage.
func (l *LocalFS) List(ctx context.Context, prefix string) iter.Seq2[Info, error] {
	return func(yield func(Info, error) bool) {
		if err := validatePrefix(prefix); err != nil {
			yield(Info{}, err)
			return
		}
		entries, err := fs.ReadDir(l.root.FS(), strings.TrimSuffix(prefix, "/")) // sorted
		if err != nil {
			yield(Info{}, fsError("list", prefix, err))
			return
		}
		for _, e := range entries {
			key := prefix + e.Name()
			if validateKey(key) != nil {
				continue
			}
			info, err := l.Stat(ctx, key)
			if errors.Is(err, ErrNotFound) {
				continue // deleted in the meantime
			}
			if !yield(info, err) || err != nil {
				return
			}
		}
	}
}

func fileInfo(key string, fi fs.FileInfo) Info {
	return Info{
		Key:          key,
		Size:         fi.Size(),
		ContentType:  contentType(key),
		ETag:         fmt.Sprintf(`"%x-%x"`, fi.ModTime().UnixNano(), fi.Size()),
		LastModified: fi.ModTime().UTC(),
	}
}

func fsError(op, key string, err error) error {
	if errors.Is(err, fs.ErrNotExist) {
		err = ErrNotFound
	}
	return fmt.Errorf("storage: %s %s: %w", op, key, err)
}

// ctxReader stops reading when ctx is done.
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c *ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}
