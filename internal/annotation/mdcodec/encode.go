package mdcodec

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Meta describes an export.
type Meta struct {
	BookTitle  string
	BookSHA256 string // 64 lower-case hex characters
	ExportedBy string // display name
	ExportedAt time.Time
}

type highlightJSON struct {
	Page  int    `json:"page"`
	Color string `json:"color"`
	Rects []Rect `json:"rects"`
}

type pageJSON struct {
	Page int `json:"page"`
}

var (
	escaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
	// hashLine matches body lines that would read as a heading, or as an already
	// escaped one.
	hashLine = regexp.MustCompile(`(?m)^\\*#`)
)

// Encode writes the export file. Highlights are sorted by page and position;
// page notes and bookmarks are sorted by page and otherwise keep the order given
// (pass page notes in created_at order). It fails only for an invalid
// BookSHA256 or a rect that is not a finite number: other values are the
// caller's to validate, and Decode reports them. A title or display name longer
// than 1000 characters is cut off.
func Encode(m Meta, bookmarks []Bookmark, highlights []Highlight, notes []PageNote) ([]byte, error) {
	if !validSHA256(m.BookSHA256) {
		return nil, fmt.Errorf("mdcodec: invalid book SHA-256 %q", m.BookSHA256)
	}
	m.BookTitle, m.ExportedBy = clip(m.BookTitle), clip(m.ExportedBy)
	bookmarks, highlights, notes = slices.Clone(bookmarks), slices.Clone(highlights), slices.Clone(notes)
	slices.SortStableFunc(bookmarks, func(a, b Bookmark) int { return cmp.Compare(a.Page, b.Page) })
	slices.SortStableFunc(notes, func(a, b PageNote) int { return cmp.Compare(a.Page, b.Page) })
	slices.SortStableFunc(highlights, func(a, b Highlight) int {
		ra, rb := firstRect(a), firstRect(b)
		return cmp.Or(cmp.Compare(a.Page, b.Page), cmp.Compare(ra[1], rb[1]), cmp.Compare(ra[0], rb[0]))
	})

	var out bytes.Buffer
	fmt.Fprintf(&out, "---\nagam_annotations: %d\nbook_title: %s\nbook_sha256: %s\nexported_by: %s\nexported_at: %s\n---\n",
		FormatVersion, quoteYAML(m.BookTitle), quoteYAML(m.BookSHA256), quoteYAML(m.ExportedBy),
		quoteYAML(m.ExportedAt.UTC().Format(time.RFC3339)))
	fmt.Fprintf(&out, "\n# %s — Anotasi\n", escaper.Replace(NormalizeLabel(m.BookTitle)))

	for len(highlights)+len(notes) > 0 {
		page := 0
		if len(notes) == 0 || len(highlights) > 0 && highlights[0].Page <= notes[0].Page {
			page = highlights[0].Page
		} else {
			page = notes[0].Page
		}
		fmt.Fprintf(&out, "\n## Halaman %d\n", page)
		for ; len(highlights) > 0 && highlights[0].Page == page; highlights = highlights[1:] {
			if err := writeHighlight(&out, highlights[0]); err != nil {
				return nil, err
			}
		}
		for ; len(notes) > 0 && notes[0].Page == page; notes = notes[1:] {
			out.WriteByte('\n')
			if err := writeComment(&out, "note", pageJSON{page}); err != nil {
				return nil, err
			}
			fmt.Fprintf(&out, "\n%s\n", escapeBody(notes[0].Body))
		}
	}

	if len(bookmarks) > 0 {
		out.WriteString("\n## Bookmarks\n\n")
	}
	for _, b := range bookmarks {
		fmt.Fprintf(&out, "- Halaman %d ", b.Page)
		if label := NormalizeLabel(b.Label); label != "" {
			fmt.Fprintf(&out, "— %s ", escaper.Replace(label))
		}
		if err := writeComment(&out, "bookmark", pageJSON{b.Page}); err != nil {
			return nil, err
		}
		out.WriteByte('\n')
	}
	return out.Bytes(), nil
}

func writeHighlight(out *bytes.Buffer, h Highlight) error {
	out.WriteByte('\n')
	for line := range strings.SplitSeq(escaper.Replace(NormalizeText(h.Quote)), "\n") {
		if line == "" {
			out.WriteString(">\n")
		} else {
			fmt.Fprintf(out, "> %s\n", line)
		}
	}
	rects := slices.Clone(h.Rects)
	for i := range rects {
		for j := range rects[i] {
			rects[i][j] += 0 // -0 becomes 0
		}
	}
	if err := writeComment(out, "highlight", highlightJSON{h.Page, h.Color, rects}); err != nil {
		return err
	}
	out.WriteByte('\n')
	if note := escapeBody(h.Note); note != "" {
		fmt.Fprintf(out, "\n**Note:** %s\n", note)
	}
	return nil
}

// writeComment writes an agam:* comment. json.Marshal uses the shortest number
// format that round-trips and escapes "<" and ">", so the payload cannot end the
// comment early.
func writeComment(out *bytes.Buffer, kind string, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("mdcodec: encode %s: %w", kind, err)
	}
	fmt.Fprintf(out, "<!-- agam:%s %s -->", kind, data)
	return nil
}

// clip returns the first maxMetaChars characters of s.
func clip(s string) string {
	n := 0
	for i := range s {
		if n == maxMetaChars {
			return s[:i]
		}
		n++
	}
	return s
}

func escapeBody(s string) string {
	return hashLine.ReplaceAllString(escaper.Replace(NormalizeText(s)), `\$0`)
}

func firstRect(h Highlight) Rect {
	if len(h.Rects) == 0 {
		return Rect{}
	}
	return h.Rects[0]
}

// quoteYAML returns s as a YAML double-quoted scalar. JSON strings are nearly
// that, but YAML also forbids the raw control characters escaped here.
func quoteYAML(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range strings.ToValidUTF8(s, "\uFFFD") {
		switch {
		case r == '"' || r == '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		case r < 0x20, r >= 0x7f && r < 0xa0, r == 0x2028, r == 0x2029, r == 0xfeff, r == 0xfffe, r == 0xffff:
			fmt.Fprintf(&b, `\u%04x`, r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}
