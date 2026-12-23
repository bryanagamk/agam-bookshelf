package mdcodec

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

// File is a decoded export. Items and Errors are both in file order; together
// they hold exactly one entry per agam:* comment line.
type File struct {
	Header Header
	Items  []Item
	Errors []*ItemError
}

var (
	escapedHash   = regexp.MustCompile(`(?m)^\\(\\*#)`)
	rawHTML       = regexp.MustCompile(`<[A-Za-z/!?]`)
	unescaper     = strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&")
	fileKinds     = map[string]Kind{"highlight": KindHighlight, "note": KindPageNote, "bookmark": KindBookmark}
	maxKindInText = 40
)

const (
	notePrefix = "**Note:**"
	asciiSpace = " \t\r\n\f" // `\s` in Go regular expressions
)

// Decode parses an export file. A problem with the file as a whole is returned
// as a *FileError; problems with single annotations end up in File.Errors.
func Decode(data []byte) (*File, error) {
	if len(data) > MaxBytes {
		return nil, ErrTooLarge
	}
	if !utf8.Valid(data) {
		return nil, invalidFormat(0, "not valid UTF-8")
	}
	text := strings.TrimPrefix(string(data), "\uFEFF")
	front, err := frontMatter(text)
	if err != nil {
		return nil, err
	}
	header, err := parseHeader(front)
	if err != nil {
		return nil, err
	}

	lines := splitLines(text)
	f := &File{Header: header}
	for i := strings.Count(front, "\n") + 2; i < lines.len(); i++ { // after both "---"
		line := lines.at(i)
		if !strings.Contains(line, "agam:") {
			continue
		}
		c, ok := findComment(line)
		if !ok {
			continue
		}
		a, itemErr := c.decode(lines, i)
		if itemErr != nil {
			itemErr.Line = i + 1
			f.Errors = append(f.Errors, itemErr)
		} else {
			f.Items = append(f.Items, Item{Line: i + 1, Annotation: a})
		}
	}
	return f, nil
}

// lines are the lines of a text. A file may have millions of empty lines, for
// which a []string would take 16 times the size of the file. MaxBytes fits in an
// int32.
type lines struct {
	text   string
	starts []int32
}

func splitLines(text string) lines {
	starts := make([]int32, 1, strings.Count(text, "\n")+1)
	for start := 0; ; {
		n := strings.IndexByte(text[start:], '\n')
		if n < 0 {
			return lines{text, starts}
		}
		start += n + 1
		starts = append(starts, int32(start)) //nolint:gosec // at most MaxBytes
	}
}

func (l lines) len() int { return len(l.starts) }

// at returns line i without its line ending.
func (l lines) at(i int) string {
	end := len(l.text)
	if i+1 < len(l.starts) {
		end = int(l.starts[i+1]) - 1
	}
	return strings.TrimRight(l.text[l.starts[i]:end], "\r")
}

// join returns the lines from i up to, but not including, end.
func (l lines) join(i, end int) string {
	if i >= end {
		return ""
	}
	last := int(l.starts[end-1]) + len(l.at(end-1))
	return crlfToLF(l.text[l.starts[i]:last])
}

func invalidFormat(line int, detail string) *FileError {
	e := *ErrInvalidFormat
	e.Line, e.Detail = line, detail
	return &e
}

// frontMatter returns the lines between the opening and the closing "---", each
// ending in "\n". It gives up at maxFrontMatterBytes.
func frontMatter(text string) (string, error) {
	first, rest, _ := strings.Cut(text, "\n")
	if strings.TrimRight(first, "\r") != "---" {
		return "", invalidFormat(1, "the first line is not ---")
	}
	start := len(text) - len(rest)
	for pos := start; pos+len("---") <= maxFrontMatterBytes; {
		line, _, more := strings.Cut(text[pos:], "\n")
		if strings.TrimRight(line, "\r") == "---" {
			return crlfToLF(text[start:pos]), nil
		}
		if !more {
			return "", invalidFormat(1, "front-matter is not closed")
		}
		pos += len(line) + 1
	}
	e := invalidFormat(1, "front-matter is larger than 64 KB or not closed")
	e.Message = "Bagian awal file (front-matter di antara dua baris ---) melebihi batas 64 KB atau tidak ditutup."
	return "", e
}

// parseHeader reads the front-matter as a YAML node tree. Aliases are never
// expanded, so a "billion laughs" document costs no more than its size.
func parseHeader(src string) (Header, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(src), &doc); err != nil {
		return Header{}, invalidFormat(0, err.Error())
	}
	if len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		return Header{}, invalidFormat(2, "front-matter is not a mapping")
	}
	fields := map[string]*yaml.Node{}
	pairs := doc.Content[0].Content
	for i := 0; i+1 < len(pairs); i += 2 {
		key, value := pairs[i], pairs[i+1]
		if key.Kind != yaml.ScalarNode {
			continue
		}
		if fields[key.Value] != nil {
			return Header{}, invalidFormat(key.Line+1, "duplicate front-matter key")
		}
		fields[key.Value] = value
	}
	text := func(key string) string {
		if n := fields[key]; n != nil && n.Kind == yaml.ScalarNode && n.ShortTag() != "!!null" {
			return n.Value
		}
		return ""
	}
	line := func(key string) int { // of the key's value, in the file
		if n := fields[key]; n != nil {
			return n.Line + 1
		}
		return 1
	}

	version := 0
	if n := fields["agam_annotations"]; n == nil || n.ShortTag() != "!!int" || n.Decode(&version) != nil {
		return Header{}, invalidFormat(line("agam_annotations"), "agam_annotations is missing or not an integer")
	}
	if version != FormatVersion {
		e := *ErrUnsupportedVersion
		e.Found = version
		e.Message = fmt.Sprintf("Versi format anotasi %d tidak didukung.", version)
		return Header{}, &e
	}
	h := Header{
		FormatVersion: version,
		BookSHA256:    text("book_sha256"),
		BookTitle:     text("book_title"),
		ExportedBy:    text("exported_by"),
		ExportedAt:    text("exported_at"),
	}
	if !validSHA256(h.BookSHA256) {
		return Header{}, invalidFormat(line("book_sha256"), "book_sha256 is missing or not 64 lower-case hex characters")
	}
	return h, nil
}

func validSHA256(s string) bool {
	return len(s) == 64 && strings.Trim(s, "0123456789abcdef") == ""
}

// comment is a line with an agam:* comment, split up.
type comment struct {
	before, name, payload, after string
}

// findComment returns the first complete agam:* comment on a line, as matched by
// `<!--\s*agam:([a-z_]+)\s*(.*?)\s*-->`. This and the functions below run on every
// line of a file, so they do without regexp.
func findComment(line string) (comment, bool) {
	for from := 0; ; {
		start, rest, ok := cutOpening(line, from)
		if !ok {
			return comment{}, false
		}
		payload := strings.TrimLeft(rest, "abcdefghijklmnopqrstuvwxyz_")
		if name := rest[:len(rest)-len(payload)]; name != "" {
			payload, after, ok := strings.Cut(payload, "-->")
			return comment{line[:start], name, strings.TrimSpace(payload), after}, ok
		}
		from = len(line) - len(rest)
	}
}

// cutOpening finds the first `<!--\s*agam:` at or after from. It returns where
// that starts and the text that follows it.
func cutOpening(line string, from int) (start int, rest string, ok bool) {
	for {
		i := strings.Index(line[from:], "<!--")
		if i < 0 {
			return 0, "", false
		}
		start, from = from+i, from+i+len("<!--")
		if rest, ok = strings.CutPrefix(strings.TrimLeft(line[from:], asciiSpace), "agam:"); ok {
			return start, rest, true
		}
	}
}

// bookmarkLabel returns the label in the text before a bookmark comment, which
// must match `^\s*[-*+]\s+(.*)$`. From that it removes `^Halaman \d+` and then
// `^\s*[—–-](\s+|$)`.
func bookmarkLabel(before string) (label string, ok bool) {
	s := strings.TrimLeft(before, asciiSpace)
	if len(s) < 2 || strings.IndexByte("-*+", s[0]) < 0 || strings.IndexByte(asciiSpace, s[1]) < 0 {
		return "", false
	}
	label = strings.TrimSpace(s[1:])
	if digits, ok := strings.CutPrefix(label, "Halaman "); ok {
		if rest := strings.TrimLeft(digits, "0123456789"); rest != digits {
			label = rest
		}
	}
	for _, dash := range []string{"—", "–", "-"} {
		rest, ok := strings.CutPrefix(strings.TrimLeft(label, asciiSpace), dash)
		if ok && (rest == "" || strings.IndexByte(asciiSpace, rest[0]) >= 0) {
			label = rest
			break
		}
	}
	return strings.TrimSpace(label), true
}

// isHeading matches `^#{1,6}(\s|$)`.
func isHeading(line string) bool {
	rest := strings.TrimLeft(line, "#")
	n := len(line) - len(rest)
	return n >= 1 && n <= 6 && (rest == "" || strings.IndexByte(asciiSpace, rest[0]) >= 0)
}

// isQuoteLine matches `^ {0,3}>`.
func isQuoteLine(line string) bool {
	rest := strings.TrimLeft(line, " ")
	return len(line)-len(rest) <= 3 && strings.HasPrefix(rest, ">")
}

// decode validates the item whose comment is on line i. The checks run in the
// normative order (README §1.3) and the first failure wins.
func (c comment) decode(lines lines, i int) (Annotation, *ItemError) {
	kind := fileKinds[c.name]

	// 1. malformed_comment
	malformed := strings.TrimSpace(c.after) != ""
	label := ""
	switch kind {
	case KindHighlight, KindPageNote:
		malformed = malformed || strings.TrimSpace(c.before) != ""
	case KindBookmark:
		var ok bool
		if label, ok = bookmarkLabel(c.before); !ok {
			malformed = true
		}
	}
	if malformed {
		return nil, &ItemError{
			Kind: kind, Page: leadingPage(c.payload), Reason: ReasonMalformedComment,
			Message: "Komentar anotasi harus berdiri sendiri di barisnya (bookmark: di dalam item daftar).",
		}
	}
	// 2. unknown_kind
	if kind == "" {
		return nil, &ItemError{
			Reason:  ReasonUnknownKind,
			Message: fmt.Sprintf("Jenis anotasi %q tidak dikenal.", c.name[:min(len(c.name), maxKindInText)]),
		}
	}

	// The content is extracted first because every later error has a preview.
	var raw, rawNote string // still escaped
	var text, note string
	switch kind {
	case KindHighlight:
		raw, rawNote = quoteAbove(lines, i), noteBelow(lines, i)
		text, note = unescaper.Replace(raw), unescapeBody(rawNote)
	case KindPageNote:
		raw = strings.TrimSpace(untilTerminator(lines, i+1))
		text = unescapeBody(raw)
	case KindBookmark:
		raw = label
		text = NormalizeLabel(unescaper.Replace(raw))
	}
	page := 0
	fail := func(r Reason, message string) (Annotation, *ItemError) {
		return nil, &ItemError{Kind: kind, Page: page, Reason: r, Message: message, Preview: preview(text)}
	}

	// 3. malformed_json
	payload := []byte(c.payload)
	if !json.Valid(payload) || payload[0] != '{' {
		return fail(ReasonMalformedJSON, "Data JSON pada komentar tidak valid.")
	}
	fields := map[string]json.RawMessage{} // only the known ones: there may be a million others
	eachMember(payload, func(key string, value json.RawMessage) bool {
		if key == "page" || key == "color" || key == "rects" {
			fields[key] = value
		}
		return true
	})
	// 4. invalid_page
	if page = parsePage(fields["page"]); page == 0 {
		return fail(ReasonInvalidPage, "Nomor halaman harus bilangan bulat ≥ 1.")
	}
	// 5–6. invalid_color, invalid_rects
	var color string
	var rects []Rect
	if kind == KindHighlight {
		if json.Unmarshal(fields["color"], &color) != nil || !slices.Contains(Colors, color) {
			return fail(ReasonInvalidColor, "Warna harus salah satu dari: yellow, green, blue, red.")
		}
		var ok bool
		if rects, ok = parseRects(fields["rects"]); !ok {
			return fail(ReasonInvalidRects, "Setiap rect harus 4 angka 0–1 dengan x+w ≤ 1 dan y+h ≤ 1.")
		}
	}
	// 7. missing_quote, empty_body
	if text == "" && kind == KindHighlight {
		return fail(ReasonMissingQuote, "Highlight tidak memiliki kutipan (blockquote) tepat di atas komentar.")
	}
	if text == "" && kind == KindPageNote {
		return fail(ReasonEmptyBody, "Isi note kosong.")
	}
	// 8. unsafe_content. HTML is looked for in the raw text, where legitimate "<"
	// is escaped. Links are checked after unescaping, because that is the text
	// the API checked when the note was created: `[x](<https://a>)` is exported as
	// `[x](&lt;https://a&gt;)`. Quotes and labels are plain text, not Markdown, so
	// `f[i](x)` is no link there.
	body := note
	if kind == KindPageNote {
		body = text
	}
	if rawHTML.MatchString(raw) || rawHTML.MatchString(rawNote) || HasUnsafeLink(body) {
		return fail(ReasonUnsafeContent, "Isi mengandung HTML atau tautan yang tidak diizinkan.")
	}
	// 9. content_too_long
	switch {
	case kind == KindBookmark && utf8.RuneCountInString(text) > maxLabelChars:
		return fail(ReasonContentTooLong, "Label bookmark melebihi 200 karakter.")
	case kind == KindHighlight && utf8.RuneCountInString(text) > maxTextChars:
		return fail(ReasonContentTooLong, "Kutipan melebihi 10.000 karakter.")
	case utf8.RuneCountInString(text) > maxTextChars, utf8.RuneCountInString(note) > maxTextChars:
		return fail(ReasonContentTooLong, "Isi note melebihi 10.000 karakter.")
	}

	switch kind {
	case KindHighlight:
		return Highlight{Page: page, Color: color, Rects: rects, Quote: text, Note: note}, nil
	case KindPageNote:
		return PageNote{Page: page, Body: text}, nil
	default:
		return Bookmark{Page: page, Label: text}, nil
	}
}

// quoteAbove returns the blockquote that ends on the line above line i.
func quoteAbove(lines lines, i int) string {
	start := i
	for start > 0 && isQuoteLine(lines.at(start-1)) {
		start--
	}
	var quote strings.Builder
	for ; start < i; start++ {
		_, line, _ := strings.Cut(lines.at(start), ">")
		quote.WriteString(strings.TrimPrefix(line, " "))
		quote.WriteByte('\n')
	}
	return strings.TrimSpace(quote.String())
}

// noteBelow returns the note of the highlight whose comment is on line i.
func noteBelow(lines lines, i int) string {
	for i++; i < lines.len(); i++ {
		line := lines.at(i)
		if strings.TrimSpace(line) == "" {
			continue
		}
		if first, ok := strings.CutPrefix(line, notePrefix); ok {
			return strings.TrimSpace(first + "\n" + untilTerminator(lines, i+1))
		}
		break
	}
	return ""
}

// untilTerminator returns the text from line i up to the line that ends a note
// body. It is not trimmed: blank lines can be in the middle of the whole body.
func untilTerminator(lines lines, i int) string {
	end := i
	for ; end < lines.len(); end++ {
		line := lines.at(end)
		if _, _, comment := cutOpening(line, 0); comment || isHeading(line) || isQuoteLine(line) {
			break
		}
	}
	return lines.join(i, end)
}

func unescapeBody(s string) string {
	return escapedHash.ReplaceAllString(unescaper.Replace(s), "$1")
}

// parsePage returns 0 unless raw is an integer literal ≥ 1.
func parsePage(raw json.RawMessage) int {
	n, err := strconv.Atoi(string(raw))
	if err != nil || n < 1 {
		return 0
	}
	return n
}

func parseRects(raw json.RawMessage) ([]Rect, bool) {
	// Valid rects have 4 numbers each. More commas than that cannot be valid, and
	// decoding them would take a multiple of their size in memory.
	if bytes.Count(raw, []byte(",")) >= 4*maxRects {
		return nil, false
	}
	var in [][]*float64 // pointers tell null from 0
	if json.Unmarshal(raw, &in) != nil || len(in) == 0 || len(in) > maxRects {
		return nil, false
	}
	rects := make([]Rect, len(in))
	for i, r := range in {
		if len(r) != 4 {
			return nil, false
		}
		for j, v := range r {
			if v == nil || *v < 0 || *v > 1 {
				return nil, false
			}
			rects[i][j] = *v + 0 // -0 becomes 0
		}
		if r := rects[i]; r[0]+r[2] > 1+rectTolerance || r[1]+r[3] > 1+rectTolerance {
			return nil, false
		}
	}
	return rects, true
}

// leadingPage reads "page" from a payload that may be cut off, as happens when
// a JSON string contains "-->". It only looks at complete top-level members.
func leadingPage(payload string) (page int) {
	eachMember([]byte(payload), func(key string, value json.RawMessage) bool {
		if key == "page" {
			page = parsePage(value)
		}
		return key != "page"
	})
	return page
}

// eachMember calls f for the members of a JSON object, until f returns false or
// the JSON turns out to be malformed.
func eachMember(object []byte, f func(key string, value json.RawMessage) bool) {
	dec := json.NewDecoder(bytes.NewReader(object))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return
	}
	for dec.More() {
		key, err := dec.Token()
		var value json.RawMessage
		if err != nil || dec.Decode(&value) != nil {
			return
		}
		if k, ok := key.(string); !ok || !f(k, value) {
			return
		}
	}
}
