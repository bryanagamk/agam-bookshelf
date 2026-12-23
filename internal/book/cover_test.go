package book

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
)

func jpegImage(t *testing.T, width, height int) string {
	t.Helper()
	img := image.NewYCbCr(image.Rect(0, 0, width, height), image.YCbCrSubsampleRatio420)
	for i := range img.Y {
		img.Y[i] = byte(i)
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// withSize changes the dimensions in the header (SOF0 segment) of a JPEG.
func withSize(t *testing.T, data string, width, height uint16) string {
	t.Helper()
	b := []byte(data)
	i := bytes.Index(b, []byte{0xFF, 0xC0})
	if i < 0 {
		t.Fatal("no SOF0")
	}
	binary.BigEndian.PutUint16(b[i+5:], height)
	binary.BigEndian.PutUint16(b[i+7:], width)
	return string(b)
}

func (s *flakyStorage) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	if s.putErr != nil {
		return s.putErr
	}
	err := s.Storage.Put(ctx, key, r, size)
	if s.afterPut != nil {
		s.afterPut()
	}
	return err
}

func (e *env) putCover(id int64, body string) *httptest.ResponseRecorder {
	e.Helper()
	return e.do(1, http.MethodPut, fmt.Sprintf("/books/%d/cover", id), "image/jpeg", body)
}

func TestReplaceCover(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, _ := e.addBook("A", false)
	first := decode[Detail](e, e.putCover(id, jpegImage(t, 600, 850)))
	second := decode[Detail](e, e.putCover(id, jpegImage(t, 10, 10)))
	if first.CoverURL == nil || second.CoverURL == nil || *first.CoverURL == *second.CoverURL || !second.UpdatedAt.After(first.UpdatedAt) {
		t.Errorf("covers %v and %v", first.CoverURL, second.CoverURL)
	}
	var key string
	if err := e.db.Read().QueryRowContext(t.Context(), "SELECT cover_key FROM books WHERE id = ?", id).Scan(&key); err != nil {
		t.Fatal(err)
	}
	e.wantObjects("only the new cover is left", pdf, key)
	o, err := e.store.Open(t.Context(), key, struct{ Offset, Length int64 }{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = o.Body.Close() }()
	if got, err := io.ReadAll(o.Body); err != nil || string(got) != jpegImage(t, 10, 10) {
		t.Errorf("stored %d bytes, %v", len(got), err)
	}
}

func TestInvalidCovers(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, cover := e.addBook("A", true)
	good := jpegImage(t, 60, 80)
	var pngImage bytes.Buffer
	gray := image.NewGray(image.Rect(0, 0, 5, 5))
	gray.Set(1, 1, color.White)
	if err := png.Encode(&pngImage, gray); err != nil {
		t.Fatal(err)
	}
	scan := good[strings.Index(good, "\xFF\xDA") : len(good)-2]
	for name, body := range map[string]string{
		"empty":            "",
		"text":             "<html>",
		"PNG":              pngImage.String(),
		"only the start":   good[:20],
		"cut off":          good[:len(good)/2],
		"huge dimensions":  withSize(t, good, 65535, 65535),
		"above the limit":  withSize(t, good, 2000, 1001),
		"no width":         withSize(t, good, 0, 80),
		"no height":        withSize(t, good, 60, 0),
		"other dimensions": withSize(t, good, 1000, 1000), // not enough data
		"many scans":       good[:len(good)-2] + strings.Repeat(scan, 200) + "\xFF\xD9",
	} {
		t.Log(name)
		e.wantError(e.putCover(id, body), 415, "unsupported_media_type")
	}
	e.wantError(e.do(1, http.MethodPut, fmt.Sprintf("/books/%d/cover", id), "image/png", good), 415, "unsupported_media_type")
	rec := e.putCover(id, good+strings.Repeat("x", MaxCoverBytes))
	e.wantError(rec, 413, "payload_too_large")
	if !strings.Contains(rec.Body.String(), `"max_bytes":2097152`) {
		t.Errorf("no limit in %s", rec.Body)
	}
	e.wantObjects("after refused covers", pdf, cover)
}

func TestCoverWhileTheStorageFails(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, cover := e.addBook("A", true)
	before := e.get(1, id)
	good := jpegImage(t, 60, 80)

	e.store.putErr = errors.New("storage is down")
	e.wantError(e.putCover(id, good), 500, "internal_error")
	if after := e.get(1, id); *after.CoverURL != *before.CoverURL || !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Errorf("changed to %+v", after)
	}
	e.wantObjects("after a failed upload", pdf, cover)

	// The new cover is saved, only the old object stays for the next time.
	e.store.putErr, e.store.deleteErr = nil, errors.New("storage is down")
	if b := decode[Detail](e, e.putCover(id, good)); *b.CoverURL == *before.CoverURL {
		t.Error("the cover did not change")
	}
	if n := len(e.objects()); n != 3 {
		t.Errorf("%d objects, want 3", n)
	}
	e.store.deleteErr = nil
	decode[Detail](e, e.putCover(id, good))
	if n := len(e.objects()); n != 2 {
		t.Errorf("%d objects, want PDF and cover", n)
	}
}

// The new object must not stay when the book disappears during the upload.
func TestCoverOfABookDeletedMeanwhile(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("A", true)
	e.store.afterPut = func() { e.deleteBook(id) }
	e.wantError(e.putCover(id, jpegImage(t, 60, 80)), 404, "not_found")
	e.wantObjects("at the end")
}

// The commit reports an error, but the new cover is saved.
func TestDiscardKeepsACoverInUse(t *testing.T) {
	e := newEnv(t, nil)
	_, pdf, cover := e.addBook("A", true)
	(&handlers{Deps: e.deps}).discard(t.Context(), cover)
	e.wantObjects("in use", pdf, cover)
	e.exec("UPDATE books SET cover_key = ''")
	(&handlers{Deps: e.deps}).discard(t.Context(), cover)
	e.wantObjects("not in use", pdf)
}

// A body that cannot be read is no server error and does not change the book.
func TestBrokenCoverUpload(t *testing.T) {
	e := newEnv(t, nil)
	id, pdf, cover := e.addBook("A", true)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.h.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), auth.User{ID: 1, Role: auth.RoleAdmin})))
	}))
	defer srv.Close()
	good := jpegImage(t, 60, 80)
	for name, body := range map[string]string{
		"cut off":   fmt.Sprintf("Content-Length: %d\r\n\r\n%s", len(good)+1, good),
		"bad chunk": "Transfer-Encoding: chunked\r\n\r\nxyz\r\n" + good,
	} {
		conn, err := net.Dial("tcp", srv.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		_, _ = fmt.Fprintf(conn, "PUT /books/%d/cover HTTP/1.1\r\nHost: x\r\nContent-Type: image/jpeg\r\n%s", id, body)
		_ = conn.(*net.TCPConn).CloseWrite()
		_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		answer, _ := io.ReadAll(conn)
		_ = conn.Close()
		// The server may notice first that the client is gone.
		if !strings.HasPrefix(string(answer), "HTTP/1.1 400") && (name == "bad chunk" || len(answer) > 0 && !strings.HasPrefix(string(answer), "HTTP/1.1 499")) {
			t.Errorf("%s: answer %q", name, answer)
		}
	}
	e.wantObjects("after the uploads", pdf, cover)
	srv.Close() // waits for the requests
	if strings.Contains(e.log.String(), "level=ERROR") {
		t.Errorf("log: %s", e.log)
	}
}
