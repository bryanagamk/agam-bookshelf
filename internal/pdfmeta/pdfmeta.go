// Package pdfmeta extracts what the catalog needs from an uploaded PDF: title,
// authors, subject, keywords, page count and SHA-256.
//
// It is a pure package: no database, HTTP or storage, no logging and no files.
// Parsing is done by pdfcpu, which loads every object of a file into memory.
// To keep memory small for big files, pdfcpu is given a view of the file in
// which page contents, images and fonts are blanked out (see mask.go).
package pdfmeta

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"runtime/metrics"
	"sync"
	"time"

	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/types"
)

// Errors about the file itself; trying the same file again cannot succeed. Any
// other error comes from reading the file or from the context and may be
// temporary. Test with errors.Is.
var (
	// ErrInvalidPDF means that the file is not a PDF or is damaged.
	ErrInvalidPDF = errors.New("pdfmeta: invalid PDF")
	// ErrPasswordRequired means that the file cannot be opened without a user
	// password (or certificate).
	ErrPasswordRequired = errors.New("pdfmeta: PDF requires a password")
	// ErrTooComplex means that the file exceeds a limit on time, memory or
	// number of objects. Such files are either enormous or malicious.
	ErrTooComplex = errors.New("pdfmeta: PDF is too complex")
)

// Metadata describes a PDF. Texts are valid UTF-8 without control characters or
// surrounding space and fit the limits of the API (BookUpdate).
type Metadata struct {
	Title     string // never empty, see chooseTitle
	Authors   []string
	Subject   string
	Keywords  []string
	PageCount int    // at least 1
	SHA256    string // lower-case hex, of the whole file
	Size      int64  // bytes
}

// limits protects the server from malicious files. They cover everything but
// the hash, which reads the file once.
type limits struct {
	timeout    time.Duration
	heapGrowth uint64 // of the whole process while parsing
	objects    int    // indirect objects
	keptBytes  int64  // encoded size of all streams that pdfcpu may load
	decodeSize int64  // decoded size of one stream
}

var defaultLimits = limits{
	timeout:    30 * time.Second,
	heapGrowth: 256 << 20,
	objects:    500_000,
	keptBytes:  64 << 20,
	decodeSize: 32 << 20,
}

// Extract reads the PDF rs from the start. filename is the original file name;
// it is the title if the PDF has no usable one.
//
// Extract returns soon after ctx is done or a limit is reached, and does not
// use rs after that. pdfcpu runs in a goroutine that then stops at its next
// read or check of the context. Within one step between checks, such as
// decompressing one stream, it cannot be interrupted.
func Extract(ctx context.Context, rs io.ReadSeeker, filename string) (Metadata, error) {
	return extract(ctx, rs, filename, defaultLimits)
}

func extract(ctx context.Context, rs io.ReadSeeker, filename string, lim limits) (Metadata, error) {
	src := &source{ctx: ctx, rs: rs}
	m, err := hashFile(src)
	if err != nil {
		return Metadata{}, err
	}

	parseCtx, cancel := context.WithTimeoutCause(ctx, lim.timeout, fmt.Errorf("%w: time limit", ErrTooComplex))
	defer cancel()
	src.setContext(parseCtx)

	doc, err := readDocument(parseCtx, src, m.Size, lim)
	// These explain any parse error better than the parser does.
	if cause := context.Cause(parseCtx); cause != nil {
		return Metadata{}, cause
	}
	if ioErr := src.failure(); ioErr != nil {
		return Metadata{}, fmt.Errorf("pdfmeta: read: %w", ioErr)
	}
	if err != nil {
		return Metadata{}, err
	}
	m.PageCount = doc.pages
	m.Title = chooseTitle(doc.xmp.title, doc.info.title, filename)
	m.Authors = chooseAuthors(doc.xmp.authors, doc.info.authors)
	m.Subject = firstText(maxSubject, doc.xmp.subject, doc.info.subject)
	m.Keywords = chooseKeywords(doc.xmp.keywords, doc.info.keywords)
	return m, nil
}

// headerSearch is how far into the file "%PDF-" may be; viewers tolerate some
// junk before it.
const headerSearch = 1024

// hashFile computes the hash and checks the header.
func hashFile(src *source) (Metadata, error) {
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return Metadata{}, fmt.Errorf("pdfmeta: read: %w", err)
	}
	h := sha256.New()
	head := make([]byte, headerSearch)
	n, err := io.ReadFull(src, head)
	if err == nil || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
		if !bytes.Contains(head[:n], []byte("%PDF-")) {
			return Metadata{}, fmt.Errorf("%w: no %%PDF- header", ErrInvalidPDF)
		}
		_, _ = h.Write(head[:n])
		var rest int64
		rest, err = io.CopyBuffer(struct{ io.Writer }{h}, src, make([]byte, 64<<10))
		if err == nil {
			return Metadata{SHA256: hex.EncodeToString(h.Sum(nil)), Size: int64(n) + rest}, nil
		}
	}
	return Metadata{}, fmt.Errorf("pdfmeta: read: %w", err)
}

// source passes reads on until its context is done, and remembers the first
// error of the underlying reader, which pdfcpu tends to hide.
type source struct {
	mu  sync.Mutex
	ctx context.Context
	rs  io.ReadSeeker
	err error
}

// setContext returns only after a read in progress has ended.
func (s *source) setContext(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ctx = ctx
}

func (s *source) failure() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

func (s *source) check() error {
	if s.err != nil {
		return s.err
	}
	return context.Cause(s.ctx)
}

func (s *source) Read(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.check(); err != nil {
		return 0, err
	}
	n, err := s.rs.Read(p)
	if err != nil && !errors.Is(err, io.EOF) {
		s.err = err
	}
	return n, err
}

func (s *source) Seek(offset int64, whence int) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.check(); err != nil {
		return 0, err
	}
	n, err := s.rs.Seek(offset, whence)
	if err != nil {
		s.err = err
	}
	return n, err
}

// document is the raw result of parsing.
type document struct {
	pages     int
	info, xmp texts
}

// texts are the metadata fields as found, not cleaned.
type texts struct {
	title    string
	authors  []string
	subject  string
	keywords []string
}

// readDocument parses the file in a goroutine and gives up on it when ctx is
// done or the heap grows too much.
func readDocument(ctx context.Context, src *source, size int64, lim limits) (document, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	src.setContext(ctx)

	type result struct {
		doc document
		err error
	}
	done := make(chan result, 1)
	go func() {
		doc, err := parse(ctx, src, size, lim)
		done <- result{doc, err}
	}()

	limit := heapBytes() + lim.heapGrowth
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case r := <-done:
			return r.doc, r.err
		case <-ctx.Done():
		case <-tick.C:
			if heapBytes() <= limit {
				continue
			}
			cancel(fmt.Errorf("%w: memory limit", ErrTooComplex))
		}
		src.setContext(ctx) // wait for a read in progress; later ones fail
		return document{}, context.Cause(ctx)
	}
}

func heapBytes() uint64 {
	s := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(s)
	return s[0].Value.Uint64()
}

func parse(ctx context.Context, src io.ReadSeeker, size int64, lim limits) (doc document, err error) {
	defer func() {
		if v := recover(); v != nil { // pdfcpu bugs on damaged files
			doc, err = document{}, fmt.Errorf("%w: parser panic: %v", ErrInvalidPDF, v)
		}
	}()
	masks, err := findMasks(ctx, src, size, lim)
	if err != nil {
		return document{}, err
	}
	doc, err = parseMasked(ctx, newMaskedFile(src, size, masks.all(false)), lim)
	if errors.Is(err, ErrInvalidPDF) && len(masks.xmp) > 0 && ctx.Err() == nil {
		// A broken XMP stream, for example one that is wrongly encrypted, makes
		// pdfcpu reject the whole file. Try without.
		doc, err = parseMasked(ctx, newMaskedFile(src, size, masks.all(true)), lim)
	}
	return doc, err
}

func parseMasked(ctx context.Context, rs io.ReadSeeker, lim limits) (document, error) {
	// Not model.NewDefaultConfiguration: that creates a configuration directory
	// in the user's home.
	conf := &model.Configuration{
		Reader15:       true,
		ValidationMode: model.ValidationRelaxed,
		Offline:        true,
		Limits:         model.DefaultResourceLimits(),
	}
	conf.Limits.MaxStreamBytes = lim.keptBytes
	conf.Limits.MaxDecodeBytes = lim.decodeSize
	conf.Limits.MaxObjectCount = lim.objects
	conf.Limits.MaxXRefEntries = lim.objects
	conf.Limits.MaxObjectStreamCount = lim.objects

	pdf, err := pdfcpu.ReadWithContext(ctx, rs, conf)
	switch {
	case errors.Is(err, pdfcpu.ErrWrongPassword), errors.Is(err, pdfcpu.ErrUnsupportedEncryptionFeature):
		return document{}, ErrPasswordRequired
	case err != nil:
		return document{}, fmt.Errorf("%w: %w", ErrInvalidPDF, err)
	}
	if len(pdf.Table) > lim.objects+1 {
		return document{}, fmt.Errorf("%w: more than %d objects", ErrTooComplex, lim.objects)
	}
	catalog, err := pdf.Catalog()
	if err != nil || catalog == nil {
		return document{}, fmt.Errorf("%w: no document catalog", ErrInvalidPDF)
	}
	var doc document
	if doc.pages, err = countPages(ctx, pdf.XRefTable, catalog["Pages"], lim); err != nil {
		return document{}, err
	}
	// Broken metadata is no reason to reject a file.
	doc.info = readInfo(pdf)
	doc.xmp = readXMP(pdf, catalog)
	return doc, nil
}

// countPages counts the leaves of the page tree. /Count is only used to avoid
// loading every page: if it equals the number of children, all are pages.
func countPages(ctx context.Context, x *model.XRefTable, root types.Object, lim limits) (int, error) {
	pages := 0
	seen := map[int]bool{}
	todo := []types.Object{root}
	for len(todo) > 0 {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		o := todo[len(todo)-1]
		todo = todo[:len(todo)-1]
		if ref, ok := o.(types.IndirectRef); ok {
			nr := ref.ObjectNumber.Value()
			if seen[nr] {
				continue // a cycle, or a page listed twice
			}
			seen[nr] = true
		}
		node, err := x.DereferenceDict(o)
		if err != nil {
			return 0, fmt.Errorf("%w: page tree: %w", ErrInvalidPDF, err)
		}
		if node == nil {
			continue
		}
		kidsObj, isNode := node["Kids"]
		if !isNode {
			if t := node.Type(); t == nil || *t != "Pages" {
				pages++
			}
			continue
		}
		kids, err := x.DereferenceArray(kidsObj)
		if err != nil {
			return 0, fmt.Errorf("%w: page tree: %w", ErrInvalidPDF, err)
		}
		if count, err := x.DereferenceInteger(node["Count"]); err == nil && count != nil && count.Value() == len(kids) {
			pages += len(kids)
		} else {
			todo = append(todo, kids...)
		}
		if pages+len(todo) > lim.objects {
			return 0, fmt.Errorf("%w: more than %d pages", ErrTooComplex, lim.objects)
		}
	}
	if pages == 0 {
		return 0, fmt.Errorf("%w: no pages", ErrInvalidPDF)
	}
	return pages, nil
}

func readInfo(pdf *model.Context) texts {
	if pdf.Info == nil {
		return texts{}
	}
	d, err := pdf.DereferenceDict(*pdf.Info)
	if err != nil {
		return texts{}
	}
	text := func(key string) string {
		o, err := pdf.Dereference(d[key])
		if err != nil {
			return ""
		}
		var b []byte
		switch o := o.(type) {
		case types.StringLiteral:
			b, err = types.Unescape(o.Value())
		case types.HexLiteral:
			b, err = o.Bytes()
		}
		if err != nil {
			return ""
		}
		return decodeText(b)
	}
	return texts{
		title:    text("Title"),
		authors:  splitAuthors(text("Author")),
		subject:  text("Subject"),
		keywords: splitKeywords(text("Keywords")),
	}
}

func readXMP(pdf *model.Context, catalog types.Dict) texts {
	sd, _, err := pdf.DereferenceStreamDict(catalog["Metadata"])
	if err != nil || sd == nil || sd.DecodeWithLimit(maxXMPDecoded) != nil {
		return texts{}
	}
	return parseXMP(sd.Content)
}
