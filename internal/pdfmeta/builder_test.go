package pdfmeta

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"io"
	"strings"
)

// builder writes test PDFs object by object, so that big ones need not fit in
// memory.
type builder struct {
	w       io.Writer
	pos     int64
	offsets map[int]int64
	next    int

	info string // object of the trailer's /Info, such as "5 0 R"

	// packed holds the plain objects that go into object streams; nil means
	// that a classic file is written.
	packed    []packedObject
	useObjStm bool
}

type packedObject struct {
	nr   int
	body string
}

func newBuilder(w io.Writer) *builder {
	b := &builder{w: w, offsets: map[int]int64{}, next: 1}
	b.raw("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
	return b
}

func (b *builder) raw(s string) {
	n, err := io.WriteString(b.w, s)
	if err != nil {
		panic(err)
	}
	b.pos += int64(n)
}

func (b *builder) reserve() int {
	b.next++
	return b.next - 1
}

func (b *builder) set(nr int, body string) {
	if b.useObjStm && !strings.Contains(body, "stream\n") {
		b.packed = append(b.packed, packedObject{nr, body})
		return
	}
	b.offsets[nr] = b.pos
	b.raw(fmt.Sprintf("%d 0 obj\n%s\nendobj\n", nr, body))
}

func (b *builder) add(body string) int {
	nr := b.reserve()
	b.set(nr, body)
	return nr
}

func (b *builder) stream(dict, data string) int {
	return b.add(streamBody(dict, data))
}

func streamBody(dict, data string) string {
	return fmt.Sprintf("<< %s /Length %d >>\nstream\n%s\nendstream", dict, len(data), data)
}

func deflate(s string) string {
	var buf bytes.Buffer
	w := zlib.NewWriter(&buf)
	_, _ = io.WriteString(w, s)
	_ = w.Close()
	return buf.String()
}

// flatPages adds a page tree node with n pages.
func (b *builder) flatPages(n int) int {
	pages := b.reserve()
	kids := make([]string, n)
	for i := range kids {
		content := b.stream("", "BT ET")
		kids[i] = ref(b.add(fmt.Sprintf("<< /Type /Page /Parent %d 0 R /MediaBox [0 0 612 792] /Contents %d 0 R >>", pages, content)))
	}
	b.set(pages, fmt.Sprintf("<< /Type /Pages /Count %d /Kids [%s] >>", n, strings.Join(kids, " ")))
	return pages
}

func ref(nr int) string { return fmt.Sprintf("%d 0 R", nr) }

// finish writes the catalog, with extra entries, and the end of the file.
func (b *builder) finish(pages int, extra string) {
	b.finishRoot(b.add(fmt.Sprintf("<< /Type /Catalog /Pages %d 0 R %s >>", pages, extra)))
}

func (b *builder) finishRoot(root int) {
	trailer := fmt.Sprintf("/Root %d 0 R /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>]", root)
	if b.info != "" {
		trailer += " /Info " + b.info
	}
	if b.useObjStm {
		b.finishXRefStream(trailer)
		return
	}
	xref := b.pos
	b.raw(fmt.Sprintf("xref\n0 %d\n0000000000 65535 f \n", b.next))
	for nr := 1; nr < b.next; nr++ {
		if at, ok := b.offsets[nr]; ok {
			b.raw(fmt.Sprintf("%010d 00000 n \n", at))
		} else {
			b.raw("0000000000 65535 f \n")
		}
	}
	b.raw(fmt.Sprintf("trailer\n<< /Size %d %s >>\nstartxref\n%d\n%%%%EOF\n", b.next, trailer, xref))
}

func (b *builder) finishXRefStream(trailer string) {
	type location struct{ stm, index int }
	inStm := map[int]location{}
	for len(b.packed) > 0 {
		group := b.packed[:min(100, len(b.packed))]
		b.packed = b.packed[len(group):]
		stm := b.reserve()
		var head, body strings.Builder
		for i, o := range group {
			inStm[o.nr] = location{stm, i}
			fmt.Fprintf(&head, "%d %d ", o.nr, body.Len())
			body.WriteString(o.body + "\n")
		}
		b.offsets[stm] = b.pos
		b.raw(fmt.Sprintf("%d 0 obj\n%s\nendobj\n", stm, streamBody(
			fmt.Sprintf("/Type /ObjStm /Filter /FlateDecode /N %d /First %d", len(group), head.Len()),
			deflate(head.String()+body.String()))))
	}
	xref := b.reserve()
	b.offsets[xref] = b.pos
	entries := make([]byte, 0, 7*b.next)
	entry := func(kind byte, a uint32, c uint16) {
		entries = append(entries, kind)
		entries = binary.BigEndian.AppendUint32(entries, a)
		entries = binary.BigEndian.AppendUint16(entries, c)
	}
	entry(0, 0, 65535)
	for nr := 1; nr < b.next; nr++ {
		if l, ok := inStm[nr]; ok {
			entry(2, uint32(l.stm), uint16(l.index))
		} else {
			entry(1, uint32(b.offsets[nr]), 0)
		}
	}
	at := b.pos
	b.raw(fmt.Sprintf("%d 0 obj\n%s\nendobj\nstartxref\n%d\n%%%%EOF\n", xref, streamBody(
		fmt.Sprintf("/Type /XRef /Filter /FlateDecode /W [1 4 2] /Size %d %s", b.next, trailer), deflate(string(entries))), at))
}

// onePage returns a one-page PDF with the given Info dictionary and XMP.
func onePage(info, xmp string) []byte {
	var buf bytes.Buffer
	b := newBuilder(&buf)
	if info != "" {
		b.info = ref(b.add(info))
	}
	extra := ""
	if xmp != "" {
		extra = "/Metadata " + ref(b.stream("/Type /Metadata /Subtype /XML", xmp))
	}
	b.finish(b.flatPages(1), extra)
	return buf.Bytes()
}

// xmpPacket wraps rdf:Description elements.
func xmpPacket(descriptions string) string {
	return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">` +
		`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">` +
		descriptions + `</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
}
