package main

import (
	"bytes"
	"compress/zlib"
	"crypto/md5"
	"fmt"
	"strings"
)

// pdfDoc is a tiny, deterministic PDF 1.7 writer: just enough to produce the
// fixtures (text pages, image-only pages, outlines, Info dictionary, XMP).
// Output is byte-for-byte reproducible because nothing depends on time or
// randomness (the trailer /ID is derived from the document name).
type pdfDoc struct {
	name string
	objs [][]byte // objs[i] is the body of object i+1
}

func newDoc(name string) *pdfDoc { return &pdfDoc{name: name} }

// reserve allocates an object number whose body is set later with set.
func (d *pdfDoc) reserve() int {
	d.objs = append(d.objs, nil)
	return len(d.objs)
}

func (d *pdfDoc) set(n int, body string) { d.objs[n-1] = []byte(body) }

func (d *pdfDoc) add(body string) int {
	n := d.reserve()
	d.set(n, body)
	return n
}

// addStream adds a stream object. When compress is true the data is
// Flate-encoded at a fixed compression level (deterministic).
func (d *pdfDoc) addStream(dict string, data []byte, compress bool) int {
	filter := ""
	if compress {
		var buf bytes.Buffer
		zw, _ := zlib.NewWriterLevel(&buf, zlib.BestCompression)
		_, _ = zw.Write(data)
		_ = zw.Close()
		data = buf.Bytes()
		filter = " /Filter /FlateDecode"
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, "<< %s%s /Length %d >>\nstream\n", dict, filter, len(data))
	b.Write(data)
	b.WriteString("\nendstream")
	n := d.reserve()
	d.objs[n-1] = b.Bytes()
	return n
}

// bytes serialises the document with a classic xref table.
func (d *pdfDoc) bytes(rootObj, infoObj int) []byte {
	var b bytes.Buffer
	b.WriteString("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n")
	offsets := make([]int, len(d.objs))
	for i, body := range d.objs {
		offsets[i] = b.Len()
		fmt.Fprintf(&b, "%d 0 obj\n", i+1)
		b.Write(body)
		b.WriteString("\nendobj\n")
	}
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(d.objs)+1)
	for _, off := range offsets {
		fmt.Fprintf(&b, "%010d 00000 n \n", off)
	}
	id := fmt.Sprintf("%x", md5.Sum([]byte("agam-bookshelf/"+d.name)))
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root %d 0 R", len(d.objs)+1, rootObj)
	if infoObj > 0 {
		fmt.Fprintf(&b, " /Info %d 0 R", infoObj)
	}
	fmt.Fprintf(&b, " /ID [<%s> <%s>] >>\nstartxref\n%d\n%%%%EOF\n", id, id, xref)
	return b.Bytes()
}

// pdfString escapes s as a PDF literal string (ASCII input only).
func pdfString(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `(`, `\(`, `)`, `\)`)
	return "(" + r.Replace(s) + ")"
}

// textContent renders lines of Helvetica text (font resource /F1) starting at
// the top-left margin of a US-Letter page. The first line is a heading.
func textContent(heading string, lines []string) []byte {
	var b strings.Builder
	b.WriteString("BT\n/F1 20 Tf\n72 720 Td\n")
	fmt.Fprintf(&b, "%s Tj\n", pdfString(heading))
	b.WriteString("/F1 12 Tf\n16 TL\n0 -32 Td\n")
	for _, l := range lines {
		fmt.Fprintf(&b, "%s Tj T*\n", pdfString(l))
	}
	b.WriteString("ET\n")
	return []byte(b.String())
}

const (
	pageW = 612 // US Letter, points
	pageH = 792
)

// page describes one page: either text (heading + lines) or an image XObject.
type page struct {
	heading string
	lines   []string
	image   int // object number of an image XObject; 0 for text pages
}

// writePages adds the page tree and returns (pagesObj, pageObjs).
func (d *pdfDoc) writePages(pages []page) (int, []int) {
	pagesObj := d.reserve()
	font := 0
	kids := make([]int, 0, len(pages))
	for _, p := range pages {
		var res, content string
		if p.image > 0 {
			res = fmt.Sprintf("<< /XObject << /Im1 %d 0 R >> >>", p.image)
			c := d.addStream("", []byte("q 540 0 0 720 36 36 cm /Im1 Do Q\n"), true)
			content = fmt.Sprintf("%d 0 R", c)
		} else {
			if font == 0 {
				font = d.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
			}
			res = fmt.Sprintf("<< /Font << /F1 %d 0 R >> >>", font)
			c := d.addStream("", textContent(p.heading, p.lines), true)
			content = fmt.Sprintf("%d 0 R", c)
		}
		kids = append(kids, d.add(fmt.Sprintf(
			"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %d %d] /Resources %s /Contents %s >>",
			pagesObj, pageW, pageH, res, content)))
	}
	var k strings.Builder
	for i, n := range kids {
		if i > 0 {
			k.WriteByte(' ')
		}
		fmt.Fprintf(&k, "%d 0 R", n)
	}
	d.set(pagesObj, fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", k.String(), len(kids)))
	return pagesObj, kids
}

// outlineItem is a node of the document outline (bookmarks / table of contents).
type outlineItem struct {
	title    string
	page     int // 0-based page index
	children []outlineItem
}

// writeOutline adds an /Outlines tree and returns its object number.
func (d *pdfDoc) writeOutline(items []outlineItem, pageObjs []int) int {
	root := d.reserve()
	first, last, count := d.writeOutlineLevel(items, root, pageObjs)
	d.set(root, fmt.Sprintf("<< /Type /Outlines /First %d 0 R /Last %d 0 R /Count %d >>", first, last, count))
	return root
}

func (d *pdfDoc) writeOutlineLevel(items []outlineItem, parent int, pageObjs []int) (first, last, count int) {
	nums := make([]int, len(items))
	for i := range items {
		nums[i] = d.reserve()
	}
	for i, it := range items {
		var b strings.Builder
		fmt.Fprintf(&b, "<< /Title %s /Parent %d 0 R /Dest [%d 0 R /Fit]", pdfString(it.title), parent, pageObjs[it.page])
		if i > 0 {
			fmt.Fprintf(&b, " /Prev %d 0 R", nums[i-1])
		}
		if i < len(items)-1 {
			fmt.Fprintf(&b, " /Next %d 0 R", nums[i+1])
		}
		count++
		if len(it.children) > 0 {
			f, l, c := d.writeOutlineLevel(it.children, nums[i], pageObjs)
			fmt.Fprintf(&b, " /First %d 0 R /Last %d 0 R /Count %d", f, l, c)
			count += c
		}
		b.WriteString(" >>")
		d.set(nums[i], b.String())
	}
	return nums[0], nums[len(nums)-1], count
}

// scanImage returns an 8-bit grayscale "scanned page": off-white paper with
// dark bars that look like lines of text, plus deterministic speckle noise.
func scanImage(w, h, seed int) []byte {
	img := make([]byte, w*h)
	state := uint32(seed*2654435761 + 1)
	rnd := func() uint32 { // xorshift32, deterministic
		state ^= state << 13
		state ^= state >> 17
		state ^= state << 5
		return state
	}
	for y := 0; y < h; y++ {
		line := (y - 20) / 9
		inLine := y >= 20 && y < h-20 && (y-20)%9 < 5
		for x := 0; x < w; x++ {
			v := byte(235)
			if inLine && x >= 16 && x < w-16-(line*37%60) {
				// break bars into "words"
				if (x+line*13)%23 < 19 {
					v = 40
				}
			}
			if rnd()%97 == 0 {
				v = byte(rnd() % 200)
			}
			img[y*w+x] = v
		}
	}
	return img
}
