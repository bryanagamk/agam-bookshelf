package storage

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"runtime"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

// testContract is the behaviour every Storage must have. The store must be
// empty.
func testContract(t *testing.T, s Storage) {
	t.Run("PutOpenStat", func(t *testing.T) { testPutOpenStat(t, s) })
	t.Run("PutSizeMismatch", func(t *testing.T) { testPutSizeMismatch(t, s) })
	t.Run("Range", func(t *testing.T) { testRange(t, s) })
	t.Run("NotFound", func(t *testing.T) { testNotFound(t, s) })
	t.Run("Delete", func(t *testing.T) { testDelete(t, s) })
	t.Run("Copy", func(t *testing.T) { testCopy(t, s) })
	t.Run("List", func(t *testing.T) { testList(t, s) })
	t.Run("InvalidArguments", func(t *testing.T) { testInvalidArguments(t, s) })
	t.Run("Canceled", func(t *testing.T) { testCanceled(t, s) })
	t.Run("PresignPut", func(t *testing.T) { testPresignPut(t, s) })
	t.Run("PresignGet", func(t *testing.T) { testPresignGet(t, s) })
	t.Run("PresignExpiry", func(t *testing.T) { testPresignExpiry(t, s) })
	t.Run("Streaming", func(t *testing.T) { testStreaming(t, s) })
}

func newID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// deleteAfter removes the object when the test ends.
func deleteAfter(t *testing.T, s Storage, key string) {
	t.Cleanup(func() { _ = s.Delete(context.WithoutCancel(t.Context()), key) })
}

func mustPut(t *testing.T, s Storage, key, content string) {
	t.Helper()
	if err := s.Put(t.Context(), key, strings.NewReader(content), int64(len(content))); err != nil {
		t.Fatalf("Put %s: %v", key, err)
	}
	deleteAfter(t, s, key)
}

func mustRead(t *testing.T, s Storage, key string, rng Range) (string, Info) {
	t.Helper()
	o, err := s.Open(t.Context(), key, rng)
	if err != nil {
		t.Fatalf("Open %s %+v: %v", key, rng, err)
	}
	b, err := io.ReadAll(o.Body)
	if err = errors.Join(err, o.Body.Close()); err != nil {
		t.Fatalf("read %s: %v", key, err)
	}
	return string(b), o.Info
}

func wantErr(t *testing.T, what string, err, want error) {
	t.Helper()
	if !errors.Is(err, want) {
		t.Errorf("%s: error = %v, want %v", what, err, want)
	}
}

// onlyReader hides Seek, like the body of an HTTP request.
type onlyReader struct{ io.Reader }

func testPutOpenStat(t *testing.T, s Storage) {
	id := newID()
	for key, wantType := range map[string]string{
		BookKey(id):        "application/pdf",
		UploadPDFKey(id):   "application/pdf",
		CoverKey(id):       "image/jpeg",
		UploadCoverKey(id): "image/jpeg",
	} {
		content := "content of " + key
		mustPut(t, s, key, content)
		got, opened := mustRead(t, s, key, Range{})
		if got != content {
			t.Errorf("%s: read %q, want %q", key, got, content)
		}
		info, err := s.Stat(t.Context(), key)
		if err != nil {
			t.Fatal(err)
		}
		for _, i := range []Info{info, opened} {
			if i.Key != key || i.Size != int64(len(content)) || i.ContentType != wantType || i.ETag != info.ETag {
				t.Errorf("%s: info = %+v", key, i)
			}
			if age := time.Since(i.LastModified); age < -time.Minute || age > time.Minute {
				t.Errorf("%s: LastModified = %v", key, i.LastModified)
			}
		}
	}

	// Replace with content of the same size, from a reader without Seek.
	key := BookKey(id)
	before, err := s.Stat(t.Context(), key)
	if err != nil {
		t.Fatal(err)
	}
	content := strings.Repeat("x", int(before.Size))
	if err := s.Put(t.Context(), key, onlyReader{strings.NewReader(content)}, before.Size); err != nil {
		t.Fatal(err)
	}
	got, after := mustRead(t, s, key, Range{})
	if got != content || after.ETag == before.ETag || after.ETag == "" {
		t.Errorf("after replacing: %q, ETag %s -> %s", got, before.ETag, after.ETag)
	}

	// Put continues at the current position of a seeker and does not close it.
	r := &closeRecorder{Reader: strings.NewReader("skipped,stored")}
	_, _ = r.Seek(8, io.SeekStart)
	if err := s.Put(t.Context(), key, r, 6); err != nil {
		t.Fatal(err)
	}
	if got, _ := mustRead(t, s, key, Range{}); got != "stored" || r.closed {
		t.Errorf("got %q, reader closed = %v", got, r.closed)
	}

	for name, r := range map[string]io.Reader{"seeker": strings.NewReader(""), "reader": onlyReader{strings.NewReader("")}} {
		if err := s.Put(t.Context(), key, r, 0); err != nil {
			t.Fatalf("empty %s: %v", name, err)
		}
		if got, info := mustRead(t, s, key, Range{}); got != "" || info.Size != 0 {
			t.Errorf("empty %s: got %q, %+v", name, got, info)
		}
	}
}

type closeRecorder struct {
	*strings.Reader
	closed bool
}

func (c *closeRecorder) Close() error { c.closed = true; return nil }

func testPutSizeMismatch(t *testing.T, s Storage) {
	key := BookKey(newID())
	mustPut(t, s, key, "original")
	broken := errors.New("broken")
	for name, tc := range map[string]struct {
		r    io.Reader
		size int64
		want error
	}{
		"short seeker":  {strings.NewReader("1234"), 5, ErrSizeMismatch},
		"long seeker":   {strings.NewReader("123456"), 5, ErrSizeMismatch},
		"short reader":  {onlyReader{strings.NewReader("1234")}, 5, ErrSizeMismatch},
		"long reader":   {onlyReader{strings.NewReader("123456")}, 5, ErrSizeMismatch},
		"not empty":     {onlyReader{strings.NewReader("1")}, 0, ErrSizeMismatch},
		"negative size": {strings.NewReader(""), -1, ErrSizeMismatch},
		"failing":       {io.MultiReader(strings.NewReader("123"), iotest.ErrReader(broken)), 5, broken},
		"fails at end":  {io.MultiReader(strings.NewReader("12345"), iotest.ErrReader(broken)), 5, broken},
	} {
		wantErr(t, name, s.Put(t.Context(), key, tc.r, tc.size), tc.want)
		if got, _ := mustRead(t, s, key, Range{}); got != "original" {
			t.Errorf("%s: failed Put changed the object to %q", name, got)
		}
	}
}

func testRange(t *testing.T, s Storage) {
	key := BookKey(newID())
	mustPut(t, s, key, "0123456789")
	for rng, want := range map[Range]string{
		{}:                       "0123456789",
		{Length: 5}:              "01234",
		{Offset: 3}:              "3456789",
		{Offset: 3, Length: 4}:   "3456",
		{Offset: 9, Length: 1}:   "9",
		{Offset: 8, Length: 100}: "89",
	} {
		if got, info := mustRead(t, s, key, rng); got != want || info.Size != 10 {
			t.Errorf("%+v: got %q (size %d), want %q (size 10)", rng, got, info.Size, want)
		}
	}
	for _, rng := range []Range{{Offset: 10}, {Offset: 11, Length: 1}, {Offset: -1}, {Length: -1}} {
		_, err := s.Open(t.Context(), key, rng)
		wantErr(t, fmt.Sprintf("%+v", rng), err, ErrInvalidRange)
	}
}

func testNotFound(t *testing.T, s Storage) {
	key := BookKey(newID())
	_, err := s.Open(t.Context(), key, Range{})
	wantErr(t, "Open", err, ErrNotFound)
	_, err = s.Open(t.Context(), key, Range{Offset: 1})
	wantErr(t, "Open range", err, ErrNotFound)
	_, err = s.Stat(t.Context(), key)
	wantErr(t, "Stat", err, ErrNotFound)
	wantErr(t, "Copy", s.Copy(t.Context(), key, BookKey(newID()), ""), ErrNotFound)

	req, err := s.PresignGet(t.Context(), key, GetOptions{TTL: DefaultPresignTTL})
	if err != nil {
		t.Fatal(err)
	}
	if resp, _ := send(t, req, nil, nil); resp.StatusCode != http.StatusNotFound {
		t.Errorf("presigned GET: status %d", resp.StatusCode)
	}
}

func testDelete(t *testing.T, s Storage) {
	key := CoverKey(newID())
	mustPut(t, s, key, "x")
	for range 2 { // the second time it no longer exists
		if err := s.Delete(t.Context(), key); err != nil {
			t.Fatal(err)
		}
		_, err := s.Stat(t.Context(), key)
		wantErr(t, "Stat", err, ErrNotFound)
	}
}

func testCopy(t *testing.T, s Storage) {
	src, dst := UploadPDFKey(newID()), BookKey(newID())
	mustPut(t, s, src, "checked")
	mustPut(t, s, dst, "old")
	checked, err := s.Stat(t.Context(), src)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Copy(t.Context(), src, dst, checked.ETag); err != nil {
		t.Fatal(err)
	}
	if got, info := mustRead(t, s, dst, Range{}); got != "checked" || info.ContentType != "application/pdf" {
		t.Errorf("copy = %q, %+v", got, info)
	}
	if got, _ := mustRead(t, s, src, Range{}); got != "checked" {
		t.Errorf("source = %q", got)
	}

	mustPut(t, s, src, "CHANGED")
	wantErr(t, "Copy of a replaced object", s.Copy(t.Context(), src, dst, checked.ETag), ErrPreconditionFailed)
	if got, _ := mustRead(t, s, dst, Range{}); got != "checked" {
		t.Errorf("failed copy changed the destination to %q", got)
	}
	if err := s.Copy(t.Context(), src, dst, ""); err != nil {
		t.Fatal(err)
	}
	if got, _ := mustRead(t, s, dst, Range{}); got != "CHANGED" {
		t.Errorf("unconditional copy = %q", got)
	}
}

func testList(t *testing.T, s Storage) {
	list := func(prefix string) (infos []Info) {
		for info, err := range s.List(t.Context(), prefix) {
			if err != nil {
				t.Fatal(err)
			}
			infos = append(infos, info)
		}
		return infos
	}
	if got := list(UploadsPrefix); len(got) != 0 {
		t.Fatalf("not empty: %+v", got)
	}
	want := []string{}
	for range 3 {
		id := newID()
		want = append(want, UploadPDFKey(id), UploadCoverKey(id))
	}
	slices.Sort(want)
	for _, key := range want {
		mustPut(t, s, key, "12345")
	}
	mustPut(t, s, BookKey(newID()), "other prefix")

	var got []string
	for _, info := range list(UploadsPrefix) {
		got = append(got, info.Key)
		stat, err := s.Stat(t.Context(), info.Key)
		if err != nil {
			t.Fatal(err)
		}
		// HEAD has whole seconds only.
		if d := info.LastModified.Sub(stat.LastModified).Abs(); d > time.Second {
			t.Errorf("%s: LastModified differs by %v", info.Key, d)
		}
		info.LastModified = stat.LastModified
		if info != stat {
			t.Errorf("List: %+v, Stat: %+v", info, stat)
		}
	}
	if !slices.Equal(got, want) {
		t.Errorf("List = %q, want %q", got, want)
	}
	for range s.List(t.Context(), UploadsPrefix) {
		break // must not panic
	}
	// Cleanup jobs delete while listing.
	for info, err := range s.List(t.Context(), UploadsPrefix) {
		if err := errors.Join(err, s.Delete(t.Context(), info.Key)); err != nil {
			t.Fatal(err)
		}
	}
	if got := list(UploadsPrefix); len(got) != 0 {
		t.Errorf("left after deleting: %+v", got)
	}
}

func testInvalidArguments(t *testing.T, s Storage) {
	ctx, id := t.Context(), newID()
	good := BookKey(id)
	mustPut(t, s, good, "x")
	for _, key := range []string{
		"", "/", ".", "..", "books", "books/", "/" + good, good + "/", good + "\n", good + "\x00",
		"../" + good, "books/../" + good, "books/./" + id + ".pdf", "books//" + id + ".pdf",
		`books\` + id + ".pdf", "books/%2e%2e/" + id + ".pdf",
		"books/../../etc/passwd", "/etc/passwd", ".tmp/" + id + ".pdf",
		"covers/" + id + ".pdf", "books/" + id + ".jpg", "books/" + id + ".exe",
		"books/" + strings.ToUpper(id[:35]) + "A.pdf",
		BookKey("x"), BookKey(""), BookKey("../" + id), UploadPDFKey("a/" + id),
	} {
		_, err := s.Open(ctx, key, Range{})
		wantErr(t, "Open "+key, err, ErrInvalidKey)
		_, err = s.Stat(ctx, key)
		wantErr(t, "Stat "+key, err, ErrInvalidKey)
		_, err = s.PresignPut(ctx, key, time.Minute)
		wantErr(t, "PresignPut "+key, err, ErrInvalidKey)
		_, err = s.PresignGet(ctx, key, GetOptions{TTL: time.Minute})
		wantErr(t, "PresignGet "+key, err, ErrInvalidKey)
		wantErr(t, "Put "+key, s.Put(ctx, key, strings.NewReader(""), 0), ErrInvalidKey)
		wantErr(t, "Delete "+key, s.Delete(ctx, key), ErrInvalidKey)
		wantErr(t, "Copy from "+key, s.Copy(ctx, key, good, ""), ErrInvalidKey)
		wantErr(t, "Copy to "+key, s.Copy(ctx, good, key, ""), ErrInvalidKey)
	}
	wantErr(t, "Copy to itself", s.Copy(ctx, good, good, ""), ErrInvalidKey)
	wantErr(t, "Copy to another type", s.Copy(ctx, good, CoverKey(id), ""), ErrInvalidKey)
	for _, prefix := range []string{"", "books", "../", ".tmp/", "etc/"} {
		n := 0
		for _, err := range s.List(ctx, prefix) {
			n++
			wantErr(t, "List "+prefix, err, ErrInvalidKey)
		}
		if n != 1 {
			t.Errorf("List %q yields %d times, want one error", prefix, n)
		}
	}
	for _, ttl := range []time.Duration{0, -time.Minute, time.Millisecond, 8 * 24 * time.Hour} {
		if _, err := s.PresignPut(ctx, good, ttl); err == nil {
			t.Errorf("PresignPut accepts TTL %v", ttl)
		}
		if _, err := s.PresignGet(ctx, good, GetOptions{TTL: ttl}); err == nil {
			t.Errorf("PresignGet accepts TTL %v", ttl)
		}
	}
	if _, err := s.PresignGet(ctx, good, GetOptions{TTL: time.Minute, ContentDisposition: "inline\r\nX-Evil: 1"}); err == nil {
		t.Error("PresignGet accepts a line break in Content-Disposition")
	}
}

func testCanceled(t *testing.T, s Storage) {
	key := BookKey(newID())
	mustPut(t, s, key, "original")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := s.Open(ctx, key, Range{})
	wantErr(t, "Open", err, context.Canceled)
	_, err = s.Stat(ctx, key)
	wantErr(t, "Stat", err, context.Canceled)
	wantErr(t, "Put", s.Put(ctx, key, strings.NewReader("new"), 3), context.Canceled)
	wantErr(t, "Delete", s.Delete(ctx, key), context.Canceled)
	if got, _ := mustRead(t, s, key, Range{}); got != "original" {
		t.Errorf("object changed to %q", got)
	}
}

// send makes a presigned request the way a browser does. edit may change it.
func send(t *testing.T, p PresignedRequest, body io.Reader, edit func(*http.Request)) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), p.Method, p.URL, body)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range p.Headers {
		req.Header.Set(name, value)
	}
	if edit != nil {
		edit(req)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp, string(b)
}

func testPresignPut(t *testing.T, s Storage) {
	id := newID()
	for key, wantType := range map[string]string{UploadPDFKey(id): "application/pdf", UploadCoverKey(id): "image/jpeg"} {
		deleteAfter(t, s, key)
		p, err := s.PresignPut(t.Context(), key, DefaultPresignTTL)
		if err != nil {
			t.Fatal(err)
		}
		if p.Method != http.MethodPut || len(p.Headers) != 1 || p.Headers["Content-Type"] != wantType {
			t.Errorf("%s: %s with headers %v", key, p.Method, p.Headers)
		}
		if left := time.Until(p.ExpiresAt); left > DefaultPresignTTL || left < DefaultPresignTTL-10*time.Second {
			t.Errorf("%s: expires in %v", key, left)
		}
		if p.ExpiresAt.Location() != time.UTC || p.ExpiresAt.Nanosecond() != 0 {
			t.Errorf("%s: ExpiresAt = %v, want whole seconds in UTC", key, p.ExpiresAt)
		}

		// None of these may store anything.
		otherKey := strings.Replace(p.URL, id, newID(), 1)
		for name, edit := range map[string]func(*http.Request){
			"other type": func(r *http.Request) { r.Header.Set("Content-Type", "text/html") },
			"no type":    func(r *http.Request) { r.Header.Del("Content-Type") },
			"other key":  func(r *http.Request) { r.URL, _ = url.Parse(otherKey) },
			"no query":   func(r *http.Request) { r.URL.RawQuery = "" },
			"GET":        func(r *http.Request) { r.Method = http.MethodGet },
			"DELETE":     func(r *http.Request) { r.Method = http.MethodDelete },
		} {
			resp, _ := send(t, p, strings.NewReader("evil"), edit)
			// MinIO answers 400 if a signed header is missing.
			if resp.StatusCode != http.StatusForbidden && (name != "no type" || resp.StatusCode != http.StatusBadRequest) {
				t.Errorf("%s, %s: status %d, want 403", key, name, resp.StatusCode)
			}
		}
		_, err = s.Stat(t.Context(), key)
		wantErr(t, "Stat after rejected requests", err, ErrNotFound)

		if resp, body := send(t, p, strings.NewReader("%PDF-1.7 "+key), nil); resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: status %d: %s", key, resp.StatusCode, body)
		}
		if got, info := mustRead(t, s, key, Range{}); got != "%PDF-1.7 "+key || info.ContentType != wantType {
			t.Errorf("%s: stored %q, %+v", key, got, info)
		}
	}
}

func testPresignGet(t *testing.T, s Storage) {
	key := BookKey(newID())
	mustPut(t, s, key, "0123456789")
	const disposition = `attachment; filename="Laskar Pelangi & Edensor.pdf"; filename*=UTF-8''Caf%C3%A9.pdf`
	p, err := s.PresignGet(t.Context(), key, GetOptions{TTL: DefaultPresignTTL, ContentDisposition: disposition})
	if err != nil {
		t.Fatal(err)
	}
	if p.Method != http.MethodGet || len(p.Headers) != 0 {
		t.Errorf("%s with headers %v; a redirect cannot add headers", p.Method, p.Headers)
	}
	resp, body := send(t, p, nil, nil)
	if resp.StatusCode != http.StatusOK || body != "0123456789" {
		t.Fatalf("status %d: %q", resp.StatusCode, body)
	}
	for name, want := range map[string]string{
		"Content-Type":        "application/pdf",
		"Content-Length":      "10",
		"Content-Disposition": disposition,
		"Accept-Ranges":       "bytes",
	} {
		if got := resp.Header.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}

	for rng, want := range map[string][2]string{
		"bytes=2-4": {"234", "bytes 2-4/10"},
		"bytes=7-":  {"789", "bytes 7-9/10"},
		"bytes=-2":  {"89", "bytes 8-9/10"},
	} {
		resp, body := send(t, p, nil, func(r *http.Request) { r.Header.Set("Range", rng) })
		if resp.StatusCode != http.StatusPartialContent || body != want[0] || resp.Header.Get("Content-Range") != want[1] {
			t.Errorf("%s: %d %q, Content-Range %q", rng, resp.StatusCode, body, resp.Header.Get("Content-Range"))
		}
	}
	resp, _ = send(t, p, nil, func(r *http.Request) { r.Header.Set("Range", "bytes=10-") })
	if resp.StatusCode != http.StatusRequestedRangeNotSatisfiable {
		t.Errorf("range after the end: status %d", resp.StatusCode)
	}

	for name, edit := range map[string]func(*http.Request){
		"other disposition": func(r *http.Request) {
			r.URL.RawQuery = strings.Replace(r.URL.RawQuery, "attachment", "inline", 1)
		},
		"PUT": func(r *http.Request) { r.Method = http.MethodPut },
	} {
		if resp, _ := send(t, p, nil, edit); resp.StatusCode != http.StatusForbidden {
			t.Errorf("%s: status %d, want 403", name, resp.StatusCode)
		}
	}

	p, err = s.PresignGet(t.Context(), key, GetOptions{TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	if resp, _ := send(t, p, nil, nil); resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Disposition") != "" {
		t.Errorf("without disposition: %d %q", resp.StatusCode, resp.Header.Get("Content-Disposition"))
	}
}

func testPresignExpiry(t *testing.T, s Storage) {
	key := BookKey(newID())
	mustPut(t, s, key, "original")
	get, err1 := s.PresignGet(t.Context(), key, GetOptions{TTL: time.Second})
	put, err2 := s.PresignPut(t.Context(), key, time.Second)
	if err := errors.Join(err1, err2); err != nil {
		t.Fatal(err)
	}
	time.Sleep(2500 * time.Millisecond)
	if resp, _ := send(t, get, nil, nil); resp.StatusCode != http.StatusForbidden {
		t.Errorf("expired GET: status %d", resp.StatusCode)
	}
	if resp, _ := send(t, put, strings.NewReader("late"), nil); resp.StatusCode != http.StatusForbidden {
		t.Errorf("expired PUT: status %d", resp.StatusCode)
	}
	if got, _ := mustRead(t, s, key, Range{}); got != "original" {
		t.Errorf("object = %q", got)
	}
}

const (
	bigSize = 128 << 20
	// maxAlloc bounds the heap bytes allocated while a big object is
	// transferred. The counter (TotalAlloc) never decreases, so unlike sampled
	// memory usage it cannot miss a peak: holding the file would add 128 MiB.
	maxAlloc = 8 << 20
)

// testStreaming moves a 128 MiB object through every method that transfers
// content. For LocalFS the HTTP server runs in this process and is measured too.
func testStreaming(t *testing.T, s Storage) {
	src, dst := UploadPDFKey(newID()), BookKey(newID())
	deleteAfter(t, s, src)
	deleteAfter(t, s, dst)
	sum := sha256.New()
	if _, err := io.Copy(sum, newBigReader()); err != nil {
		t.Fatal(err)
	}
	want := sum.Sum(nil)
	check := func(r io.Reader) error {
		got := sha256.New()
		n, err := io.Copy(got, r)
		if err == nil && (n != bigSize || !bytes.Equal(got.Sum(nil), want)) {
			err = fmt.Errorf("content differs (%d bytes)", n)
		}
		return err
	}
	measure := func(name string, f func() error) uint64 {
		t.Helper()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		start := time.Now()
		if err := f(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		elapsed := time.Since(start)
		runtime.ReadMemStats(&after)
		alloc := after.TotalAlloc - before.TotalAlloc
		t.Logf("%-13s %d MiB in %v, allocated %.2f MiB", name, bigSize>>20, elapsed.Round(time.Millisecond), float64(alloc)/(1<<20))
		return alloc
	}
	open := func(read func(io.Reader) error) error {
		o, err := s.Open(t.Context(), dst, Range{})
		if err != nil {
			return err
		}
		return errors.Join(read(o.Body), o.Body.Close())
	}

	for _, step := range []struct {
		name string
		f    func() error
	}{
		{"Put", func() error { return s.Put(t.Context(), src, onlyReader{newBigReader()}, bigSize) }},
		{"Copy", func() error { return s.Copy(t.Context(), src, dst, "") }},
		{"Open", func() error { return open(check) }},
		{"presigned PUT", func() error {
			p, err := s.PresignPut(t.Context(), src, time.Minute)
			if err != nil {
				return err
			}
			return transfer(t, p, newBigReader(), func(io.Reader) error { return nil })
		}},
		{"presigned GET", func() error {
			p, err := s.PresignGet(t.Context(), src, GetOptions{TTL: time.Minute})
			if err != nil {
				return err
			}
			return transfer(t, p, nil, check)
		}},
	} {
		if alloc := measure(step.name, step.f); alloc > maxAlloc {
			t.Errorf("%s allocated %d bytes, limit %d", step.name, alloc, maxAlloc)
		}
	}
	// Control: the measurement does notice a file that is read into memory.
	alloc := measure("(ReadAll)", func() error {
		return open(func(r io.Reader) error {
			_, err := io.ReadAll(r)
			return err
		})
	})
	if alloc < bigSize {
		t.Errorf("control allocated only %d bytes; the measurement is broken", alloc)
	}
}

func transfer(t *testing.T, p PresignedRequest, body io.Reader, read func(io.Reader) error) error {
	req, err := http.NewRequestWithContext(t.Context(), p.Method, p.URL, body)
	if err != nil {
		return err
	}
	for name, value := range p.Headers {
		req.Header.Set(name, value)
	}
	if body != nil {
		req.ContentLength = bigSize
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d", resp.StatusCode)
	}
	return read(resp.Body)
}

// newBigReader generates bigSize bytes without storing them. No two 8-byte
// words are equal, so misplaced or repeated blocks change the hash.
func newBigReader() io.Reader { return io.LimitReader(&counterReader{}, bigSize) }

type counterReader struct{ n uint64 }

func (c *counterReader) Read(p []byte) (int, error) {
	p = p[:len(p)/8*8]
	for i := 0; i < len(p); i += 8 {
		c.n++
		binary.LittleEndian.PutUint64(p[i:], c.n)
	}
	return len(p), nil
}
