package pdfmeta

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
)

// pdfcpu keeps all objects of a file in memory, including the encoded content
// of every stream, so a 200 MB scan would need more than 200 MB. This file
// finds the objects that are irrelevant for metadata, in one pass and without
// trusting the cross-reference table. pdfcpu then sees `null` in their place.
// Hiding too little costs memory, hiding too much makes a good file unreadable,
// so whatever is not perfectly clear is left alone.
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
	maxHead   = 16 << 20 // longest object, without stream data, that is examined
	maxWasted = 64 << 20 // total size of objects that could not be understood
	lookBack  = 40       // room for "N G " before "obj"

	// XMP is also attached to images. The document's own cannot be told apart
	// here, so all are kept up to these sizes.
	maxXMP      = 4 << 20
	maxXMPTotal = 8 << 20
	// maxXMPDecoded bounds the XML of a compressed XMP stream.
	maxXMPDecoded = 4 << 20
)

// irrelevantTypes are the types of dictionaries that big files have many of.
var irrelevantTypes = map[string]bool{
	"StructElem": true, "OBJR": true, "MCR": true, "Annot": true, "Action": true, "Border": true,
	"Font": true, "FontDescriptor": true, "Encoding": true, "ExtGState": true, "Group": true,
}

// keyword finds the next occurrence of a word in the window of a scanner.
type keyword struct {
	word    []byte
	at      int64 // position of the match found last, or -1
	scanned int64 // no other match starts before this
}

// reset makes the next search start at position from.
func (k *keyword) reset(from int64) { k.at, k.scanned = -1, from }

// scanner is a sliding window over the file.
type scanner struct {
	ctx  context.Context
	rs   io.ReadSeeker
	size int64

	base int64 // file position of buf[0]
	buf  []byte
	pos  int64 // everything before is done

	obj, endstream keyword
}

func findMasks(ctx context.Context, rs io.ReadSeeker, size int64, lim limits) (masks, error) {
	s := &scanner{
		ctx: ctx, rs: rs, size: size,
		obj:       keyword{word: []byte("obj"), at: -1},
		endstream: keyword{word: []byte("endstream"), at: -1},
	}
	if err := s.jump(0); err != nil {
		return masks{}, err
	}
	var m masks
	var kept, xmpTotal, wasted int64
	for wasted <= maxWasted {
		if err := ctx.Err(); err != nil {
			return masks{}, err
		}
		body, err := s.nextObject()
		if err != nil || body < 0 {
			return m, err
		}
		o, err := s.readObject(body)
		if err != nil {
			return masks{}, err
		}
		if !o.ok {
			wasted += o.end
			s.pos = body + o.resume
			continue
		}
		end := body + o.end
		s.pos = end
		if !o.stream {
			if o.irrelevant() {
				m.irrelevant = append(m.irrelevant, mask{body, end})
			}
			continue
		}
		start := s.dataStart(end)
		if end, err = s.streamEnd(o.length, start); err != nil {
			return masks{}, err
		}
		if err := s.jump(max(start, end)); err != nil {
			return masks{}, err
		}
		if end < 0 {
			continue
		}
		switch n := end - start; {
		case !o.typeKnown:
		case o.typ == "ObjStm" || o.typ == "XRef" || o.keys&keyStructure != 0:
			kept += n
		case (o.typ == "Metadata" || o.subtype == "XML") && n <= maxXMP && xmpTotal+n <= maxXMPTotal:
			xmpTotal += n
			m.xmp = append(m.xmp, mask{body, end})
		default:
			m.irrelevant = append(m.irrelevant, mask{body, end})
		}
		if kept > lim.keptBytes {
			return masks{}, fmt.Errorf("%w: more than %d bytes of object streams", ErrTooComplex, lim.keptBytes)
		}
		if len(m.irrelevant)+len(m.xmp) > 2*lim.objects {
			return masks{}, fmt.Errorf("%w: more than %d objects", ErrTooComplex, 2*lim.objects)
		}
	}
	return m, nil
}

const pdfSpace = "\x00\t\n\f\r "

// nextObject returns the position after the next "N G obj", or -1.
func (s *scanner) nextObject() (int64, error) {
	for {
		if at := s.next(&s.obj); at >= 0 {
			s.pos = at + 3
			if s.isHeader(at) {
				return s.pos, nil
			}
			continue
		}
		if s.end() >= s.size {
			return -1, nil
		}
		if err := s.fill(s.pos, scanChunk); err != nil {
			return -1, err
		}
	}
}

// readObject lexes the object at body, reading on as necessary.
func (s *scanner) readObject(body int64) (object, error) {
	for chunk := scanChunk; ; chunk *= 2 {
		o, more := lexObject(s.bytes(body, s.end()))
		if !more || s.end() >= s.size || s.end()-body >= maxHead {
			return o, nil
		}
		if err := s.fill(body, chunk); err != nil {
			return object{}, err
		}
	}
}

// isHeader reports whether the "obj" at position at ends an object header: it
// follows "N G " and is not in a comment.
func (s *scanner) isHeader(at int64) bool {
	b := s.before(at)
	line := b[bytes.LastIndexAny(b, "\r\n")+1:]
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
	return space() && digits() && space() && digits() && bytes.IndexByte(line, '%') < 0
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

// fill reads n more bytes and drops what precedes from, except for lookBack.
func (s *scanner) fill(from int64, n int) error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	keep := max(s.base, min(from, s.end())-lookBack)
	have := copy(s.buf, s.bytes(keep, s.end()))
	s.base = keep
	n = int(min(int64(n), s.size-keep-int64(have)))
	s.buf = slices.Grow(s.buf[:have], n)[:have+n]
	if _, err := io.ReadFull(s.rs, s.buf[have:]); err != nil {
		return fmt.Errorf("pdfmeta: scan: %w", err)
	}
	return nil
}

// jump continues at position to.
func (s *scanner) jump(to int64) error {
	if to < s.pos {
		s.obj.reset(to)
		s.endstream.reset(to)
	}
	s.pos = to
	if to >= s.base && to <= s.end() && len(s.buf) > 0 {
		return nil
	}
	if _, err := s.rs.Seek(to, io.SeekStart); err != nil {
		return err
	}
	s.base = to
	s.buf = s.buf[:0]
	s.obj.reset(to)
	s.endstream.reset(to)
	return s.fill(to, scanChunk)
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

// streamEnd returns the position after "endstream", or -1 if the end is not
// clear. It uses length if that is right and searches otherwise, but not past
// the start of another object: then either "endstream" is missing or the data
// contain a PDF, and the first "endobj" is taken for the end.
func (s *scanner) streamEnd(length, start int64) (int64, error) {
	if length >= 0 && length < s.size-start {
		b, err := s.peek(start + length)
		if err != nil {
			return 0, err
		}
		rest := bytes.TrimLeft(b, pdfSpace)
		if bytes.HasPrefix(rest, s.endstream.word) {
			return start + length + int64(len(b)-len(rest)+len(s.endstream.word)), nil
		}
	}
	endobj := int64(-1)
	s.pos = start
	for {
		end, obj := s.next(&s.endstream), s.next(&s.obj)
		switch {
		case obj >= 0 && (end < 0 || obj < end):
			if s.isHeader(obj) {
				return endobj, nil
			}
			s.pos = obj + 3
			if endobj < 0 && bytes.HasSuffix(s.before(obj), []byte("end")) {
				endobj = s.pos
			}
		case end >= 0:
			return end + int64(len(s.endstream.word)), nil
		case s.end() >= s.size:
			return endobj, nil
		default:
			if err := s.fill(s.pos, scanChunk); err != nil {
				return 0, err
			}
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
			fillMask(p, m, f.pos)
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

const blankLine = 4096

var spaces = bytes.Repeat([]byte(" "), blankLine)

// fillMask sets p to what is shown in place of m from position pos on: `null`
// and then blank lines. They are neither long, because pdfcpu buffers lines,
// nor many, because it handles them one by one.
func fillMask(p []byte, m mask, pos int64) {
	for rest := p; len(rest) > 0; {
		rest = rest[copy(rest, spaces):]
	}
	for i := (blankLine - pos%blankLine) % blankLine; i < int64(len(p)); i += blankLine {
		p[i] = '\n'
	}
	if i := pos - m.start; i < int64(len(nullObject)) {
		copy(p, nullObject[i:])
	}
}
