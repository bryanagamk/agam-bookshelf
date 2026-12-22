package pdfmeta

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
)

// pdfcpu keeps all objects of a file in memory, including the encoded content
// of every stream, so a 200 MB scan would need more than 200 MB. This file
// finds the objects that are irrelevant for metadata, in one pass and without
// trusting the cross-reference table. pdfcpu then sees `null` in their place.
// All other bytes keep their offsets, so its handling of cross-references,
// encryption and damaged files works as usual.

// mask is the byte range [start, end) from after "N G obj" to the end of the
// object.
type mask struct{ start, end int64 }

type masks struct {
	irrelevant []mask
	xmp        []mask // XMP metadata, to be hidden only if it is broken
}

func (m masks) all(withXMP bool) []mask {
	if !withXMP {
		return m.irrelevant
	}
	all := slices.Concat(m.irrelevant, m.xmp)
	slices.SortFunc(all, func(a, b mask) int { return int(a.start - b.start) })
	return all
}

const (
	scanChunk = 64 << 10
	maxHead   = 1 << 20 // longest dictionary that is examined
	lookBack  = 40      // room for "N G " before "obj"

	// XMP is also attached to images. The document's own cannot be told apart
	// here, so all are kept up to these sizes.
	maxXMP      = 1 << 20
	maxXMPTotal = 8 << 20
	// maxXMPDecoded bounds the XML of a compressed XMP stream.
	maxXMPDecoded = 4 << 20
)

var (
	structureStream = regexp.MustCompile(`/Type\s*/(ObjStm|XRef)\b`)
	xmpStream       = regexp.MustCompile(`/Type\s*/Metadata\b|/Subtype\s*/XML\b`)
	directLength    = regexp.MustCompile(`/Length\s+(\d{1,18})(\s+\d+\s+R\b)?`)
	typeEntry       = regexp.MustCompile(`/Type\s*/(\w+)`)

	// irrelevantTypes are the types of dictionaries that big files have many of.
	irrelevantTypes = map[string]bool{
		"StructElem": true, "OBJR": true, "MCR": true, "Annot": true, "Action": true, "Border": true,
		"Font": true, "FontDescriptor": true, "Encoding": true, "ExtGState": true, "Group": true,
	}
)

// keyword finds the next occurrence of a word in the window of a scanner.
type keyword struct {
	word    []byte
	at      int64 // position of the match found last, or -1
	scanned int64 // no other match starts before this
}

// scanner is a sliding window over the file.
type scanner struct {
	ctx  context.Context
	rs   io.ReadSeeker
	size int64

	base int64 // file position of buf[0]
	buf  []byte
	pos  int64 // everything before is done

	obj, stream, endstream keyword

	head        int64 // start of the open object's body, or -1
	noEndstream bool  // there is none after pos
}

func findMasks(ctx context.Context, rs io.ReadSeeker, size int64, lim limits) (masks, error) {
	s := &scanner{
		ctx: ctx, rs: rs, size: size, head: -1,
		obj:       keyword{word: []byte("obj"), at: -1},
		stream:    keyword{word: []byte("stream"), at: -1},
		endstream: keyword{word: []byte("endstream"), at: -1},
	}
	if err := s.jump(0); err != nil {
		return masks{}, err
	}
	var m masks
	var kept, xmpTotal int64
	for {
		o, st := s.next(&s.obj), s.next(&s.stream)
		if o < 0 && st < 0 {
			if s.end() >= s.size {
				return m, nil
			}
			if err := s.fill(); err != nil {
				return masks{}, err
			}
			continue
		}
		if o >= 0 && (st < 0 || o < st) {
			s.pos = o + 3
			body := s.head
			switch {
			case bytes.HasSuffix(s.before(o), []byte("end")):
				s.head = -1
				if body >= 0 && irrelevantDict(s.bytes(body, o)) {
					m.irrelevant = append(m.irrelevant, mask{body, o + 3})
				}
			case isObjectHeader(s.before(o)):
				s.head = o + 3
			}
		} else {
			s.pos = st + 6
			body := s.head
			if body < 0 || !bytes.HasSuffix(bytes.TrimRight(s.before(st), pdfSpace), []byte(">>")) {
				continue // also "endstream"
			}
			s.head = -1
			dict := bytes.Clone(s.bytes(body, st))
			start := s.dataStart(st + 6)
			end, err := s.streamEnd(dict, start)
			if err != nil {
				return masks{}, err
			}
			if end < 0 {
				continue // damaged; leave it to pdfcpu
			}
			if err := s.jump(end); err != nil {
				return masks{}, err
			}
			switch n := end - start; {
			case structureStream.Match(dict):
				kept += n
			case xmpStream.Match(dict) && n <= maxXMP && xmpTotal+n <= maxXMPTotal:
				xmpTotal += n
				m.xmp = append(m.xmp, mask{body, end})
			default:
				m.irrelevant = append(m.irrelevant, mask{body, end})
			}
		}
		if kept > lim.keptBytes {
			return masks{}, fmt.Errorf("%w: more than %d bytes of object streams", ErrTooComplex, lim.keptBytes)
		}
		if len(m.irrelevant)+len(m.xmp) > 2*lim.objects {
			return masks{}, fmt.Errorf("%w: more than %d objects", ErrTooComplex, 2*lim.objects)
		}
	}
}

const pdfSpace = "\x00\t\n\f\r "

// isObjectHeader reports whether b, the bytes before "obj", ends in "N G ".
func isObjectHeader(b []byte) bool {
	digits := func() bool {
		t := bytes.TrimRight(b, "0123456789")
		found := len(t) < len(b)
		b = t
		return found
	}
	space := func() bool {
		t := bytes.TrimRight(b, pdfSpace)
		found := len(t) < len(b)
		b = t
		return found
	}
	return space() && digits() && space() && digits()
}

func irrelevantDict(b []byte) bool {
	found := typeEntry.FindAllSubmatch(b, -1)
	for _, t := range found {
		if !irrelevantTypes[string(t[1])] {
			return false
		}
	}
	return len(found) > 0
}

func (s *scanner) end() int64 { return s.base + int64(len(s.buf)) }

func (s *scanner) bytes(from, to int64) []byte { return s.buf[from-s.base : to-s.base] }

func (s *scanner) before(at int64) []byte { return s.bytes(max(s.base, at-lookBack), at) }

// next returns the position of k at or after pos within the window, or -1.
// Unless the file ends there, two more bytes follow it in the window.
func (s *scanner) next(k *keyword) int64 {
	if k.at >= s.pos {
		return k.at
	}
	from, to := max(s.pos, k.scanned), s.end()
	if to < s.size {
		to -= 2
	}
	k.at = -1
	if from >= to {
		return -1
	}
	i := bytes.Index(s.bytes(from, to), k.word)
	if i < 0 {
		k.scanned = max(from, to-int64(len(k.word))+1)
		return -1
	}
	k.at = from + int64(i)
	k.scanned = k.at + 1
	return k.at
}

// fill drops what is no longer needed from the window and reads on.
func (s *scanner) fill() error {
	if s.head >= 0 && s.end()-s.head > maxHead {
		s.head = -1
	}
	keep := max(s.pos, s.end()-lookBack)
	if s.head >= 0 {
		keep = min(keep, s.head)
	}
	keep = max(s.base, min(keep, s.end()-lookBack))
	n := copy(s.buf, s.bytes(keep, s.end()))
	s.base = keep
	s.buf = slices.Grow(s.buf[:n], scanChunk)
	return s.read()
}

func (s *scanner) read() error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	n := len(s.buf)
	want := int(min(scanChunk, s.size-s.end()))
	s.buf = s.buf[:n+want]
	if _, err := io.ReadFull(s.rs, s.buf[n:]); err != nil {
		return fmt.Errorf("pdfmeta: scan: %w", err)
	}
	return nil
}

// jump continues at position to.
func (s *scanner) jump(to int64) error {
	s.pos = to
	if to >= s.base && to <= s.end() && s.buf != nil {
		return nil
	}
	if _, err := s.rs.Seek(to, io.SeekStart); err != nil {
		return err
	}
	s.base = to
	s.buf = slices.Grow(s.buf[:0], scanChunk)
	for _, k := range []*keyword{&s.obj, &s.stream, &s.endstream} {
		k.at, k.scanned = -1, to
	}
	return s.read()
}

// dataStart skips the line break after the keyword "stream".
func (s *scanner) dataStart(at int64) int64 {
	b := s.bytes(at, min(at+2, s.end()))
	switch {
	case bytes.HasPrefix(b, []byte("\r\n")):
		return at + 2
	case len(b) > 0 && (b[0] == '\n' || b[0] == '\r'):
		return at + 1
	}
	return at
}

// streamEnd returns the position after "endstream", or -1 if there is none. It
// uses /Length if that is right and searches otherwise.
func (s *scanner) streamEnd(dict []byte, start int64) (int64, error) {
	if m := directLength.FindSubmatch(dict); m != nil && len(m[2]) == 0 {
		length, err := strconv.ParseInt(string(m[1]), 10, 64)
		if err == nil && length < s.size-start {
			b, err := s.peek(start + length)
			if err != nil {
				return 0, err
			}
			rest := bytes.TrimLeft(b, pdfSpace)
			if bytes.HasPrefix(rest, s.endstream.word) {
				return start + length + int64(len(b)-len(rest)+len(s.endstream.word)), nil
			}
		}
	}
	if s.noEndstream {
		return -1, nil
	}
	s.pos = start
	for {
		if at := s.next(&s.endstream); at >= 0 {
			return at + int64(len(s.endstream.word)), nil
		}
		if s.end() >= s.size {
			s.noEndstream = true // or the next search would be as long
			return -1, s.jump(start)
		}
		if err := s.fill(); err != nil {
			return 0, err
		}
	}
}

// peek returns up to 32 bytes at position at without moving the window.
func (s *scanner) peek(at int64) ([]byte, error) {
	to := min(at+32, s.size)
	if at >= s.base && to <= s.end() {
		return s.bytes(at, to), nil
	}
	if err := s.ctx.Err(); err != nil {
		return nil, err
	}
	b := make([]byte, to-at)
	if _, err := s.rs.Seek(at, io.SeekStart); err != nil {
		return nil, err
	}
	if _, err := io.ReadFull(s.rs, b); err != nil {
		return nil, err
	}
	_, err := s.rs.Seek(s.end(), io.SeekStart)
	return b, err
}

// maskedFile is the view of the file with masks applied.
type maskedFile struct {
	rs    io.ReadSeeker
	size  int64
	masks []mask // sorted, not overlapping
	pos   int64
	rsPos int64 // -1: unknown
}

func newMaskedFile(rs io.ReadSeeker, size int64, masks []mask) *maskedFile {
	return &maskedFile{rs: rs, size: size, masks: masks, rsPos: -1}
}

func (f *maskedFile) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += f.pos
	case io.SeekEnd:
		offset += f.size
	}
	if offset < 0 {
		return 0, errors.New("pdfmeta: negative position")
	}
	f.pos = offset
	return offset, nil
}

const nullObject = "\nnull\nendobj\n" // shorter than any masked object

func (f *maskedFile) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if f.pos >= f.size {
		return 0, io.EOF
	}
	// The first mask that ends after pos.
	i, _ := slices.BinarySearchFunc(f.masks, f.pos, func(m mask, pos int64) int {
		if m.end <= pos {
			return -1
		}
		return 1
	})
	limit := f.size
	if i < len(f.masks) {
		m := f.masks[i]
		if f.pos >= m.start {
			p = p[:min(int64(len(p)), m.end-f.pos)]
			for j := range p {
				p[j] = maskByte(m, f.pos+int64(j))
			}
			f.pos += int64(len(p))
			return len(p), nil
		}
		limit = m.start
	}
	if f.rsPos != f.pos {
		if _, err := f.rs.Seek(f.pos, io.SeekStart); err != nil {
			return 0, err
		}
	}
	n, err := f.rs.Read(p[:min(int64(len(p)), limit-f.pos)])
	f.pos += int64(n)
	f.rsPos = f.pos
	return n, err
}

// maskByte writes `null` and then blank lines. They are neither long, because
// pdfcpu buffers lines, nor many, because it handles them one by one.
func maskByte(m mask, pos int64) byte {
	if i := pos - m.start; i < int64(len(nullObject)) {
		return nullObject[i]
	}
	if pos%4096 == 0 {
		return '\n'
	}
	return ' '
}
