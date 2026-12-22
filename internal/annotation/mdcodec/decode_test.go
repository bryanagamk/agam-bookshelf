package mdcodec

import (
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

const front = "---\nagam_annotations: 1\nbook_sha256: " + bookSHA + "\n---\n" // body starts on line 5

// decodeOne decodes a body that holds exactly one item.
func decodeOne(t *testing.T, body string) (Annotation, *ItemError) {
	t.Helper()
	f := mustDecode(t, []byte(front+body))
	switch {
	case len(f.Items) == 1 && len(f.Errors) == 0:
		return f.Items[0].Annotation, nil
	case len(f.Items) == 0 && len(f.Errors) == 1:
		return nil, f.Errors[0]
	}
	t.Fatalf("%q: want one item, got %d items and %d errors", body, len(f.Items), len(f.Errors))
	return nil, nil
}

func TestFileErrors(t *testing.T) {
	sha := "book_sha256: " + bookSHA + "\n"
	for name, tc := range map[string]struct {
		data string
		want error
		line int
	}{
		"too large":            {front + strings.Repeat("x", MaxBytes), ErrTooLarge, 0},
		"empty":                {"", ErrInvalidFormat, 1},
		"no front-matter":      {"# Judul\n", ErrInvalidFormat, 1},
		"space after ---":      {strings.Replace(front, "---", "--- ", 1), ErrInvalidFormat, 1},
		"not closed":           {"---\nagam_annotations: 1\n" + sha, ErrInvalidFormat, 1},
		"invalid UTF-8":        {front + "\xff", ErrInvalidFormat, 0},
		"invalid YAML":         {"---\na: [\n---\n", ErrInvalidFormat, 0},
		"empty YAML":           {"---\n---\n", ErrInvalidFormat, 2},
		"YAML list":            {"---\n- a\n---\n", ErrInvalidFormat, 2},
		"no version":           {"---\n" + sha + "---\n", ErrInvalidFormat, 1},
		"version is a string":  {"---\n" + sha + "agam_annotations: \"1\"\n---\n", ErrInvalidFormat, 3},
		"version is a float":   {"---\nagam_annotations: 1.0\n" + sha + "---\n", ErrInvalidFormat, 2},
		"duplicate key":        {"---\nagam_annotations: 1\nagam_annotations: 1\n" + sha + "---\n", ErrInvalidFormat, 3},
		"version before hash":  {"---\nagam_annotations: 0\n---\n", ErrUnsupportedVersion, 0},
		"no hash":              {"---\nagam_annotations: 1\n---\n", ErrInvalidFormat, 1},
		"upper-case hash":      {"---\nagam_annotations: 1\nbook_sha256: " + strings.ToUpper(bookSHA) + "\n---\n", ErrInvalidFormat, 3},
		"short hash":           {"---\nagam_annotations: 1\nbook_sha256: abc\n---\n", ErrInvalidFormat, 3},
		"hash is not a scalar": {"---\nagam_annotations: 1\nbook_sha256: [a]\n---\n", ErrInvalidFormat, 3},
	} {
		f, err := Decode([]byte(tc.data))
		var fe *FileError
		if f != nil || !errors.Is(err, tc.want) || !errors.As(err, &fe) || fe.Line != tc.line || fe.Message == "" {
			t.Errorf("%s: got %v, %+v", name, f, err)
		}
	}
	if _, err := Decode([]byte(front + strings.Repeat("x", MaxBytes-len(front)))); err != nil {
		t.Errorf("exactly 1 MB: %v", err)
	}
}

func TestLenientFrontMatter(t *testing.T) {
	src := "\uFEFF" + strings.ReplaceAll("---\n? [a, b]\n: x\nexported_at: 2026-12-22T10:00:00Z\nbook_title: null\nexported_by: {a: 1}\n"+
		"agam_annotations: 1\nbook_sha256: "+bookSHA+"\n---\n<!-- agam:note {\"page\":3} -->\nIsi\nnote.\n", "\n", "\r\n")
	f := mustDecode(t, []byte(src))
	if want := (Header{FormatVersion: 1, BookSHA256: bookSHA, ExportedAt: "2026-12-22T10:00:00Z"}); f.Header != want {
		t.Errorf("header %+v", f.Header)
	}
	if want := []Item{{10, PageNote{3, "Isi\nnote."}}}; !reflect.DeepEqual(f.Items, want) {
		t.Errorf("items %+v", f.Items)
	}
}

func TestDecodeItems(t *testing.T) {
	h := func(quote, note string) Annotation {
		return Highlight{1, "red", []Rect{{0, 0, 1, 1}}, quote, note}
	}
	const hc = `<!-- agam:highlight {"page":1,"color":"red","rects":[[0,0,1,1]]} -->`
	const nc = `<!-- agam:note {"page":1} -->`
	for body, want := range map[string]Annotation{
		// quote
		"> a\n>b\n   >  c\n>\n> d\n  " + hc + "  ": h("a\nb\n c\n\nd", ""),
		"> other\n\n> a\n" + hc:                    h("a", ""),
		"> &amp;lt;b&gt; &quot;\n" + hc:            h("&lt;b> &quot;", ""),
		// highlight note
		"> a\n" + hc + "\n \n\n**Note:**   x  \n\ny\n\n# h\nz":  h("a", "x  \n\ny"),
		"> a\n" + hc + "\n**Note:**\n\n":                        h("a", ""),
		"> a\n" + hc + "\n**Note:**\nx":                         h("a", "x"),
		"> a\n" + hc + "\ntext\n**Note:** x":                    h("a", ""),
		"> a\n" + hc + "\n**Note:** \\# x\n\\\\# y\n#z\n \\# w": h("a", "# x\n\\# y\n#z\n \\# w"),
		// note body terminators
		nc + "\na\n#b\n####### c\n    > d\n##\ne": PageNote{1, "a\n#b\n####### c\n    > d"},
		nc + "\na\n   > b":                        PageNote{1, "a"},
		nc + "\na\nb <!-- agam: c":                PageNote{1, "a"}, // even a broken agam comment ends a note
		// bookmark labels
		`+ Halaman 5 - x - y <!--agam:bookmark{"page":1}-->`:    Bookmark{1, "x - y"},
		`  - Halaman 5 – – x <!-- agam:bookmark {"page":1} -->`: Bookmark{1, "– x"},
		`- Tanpa halaman <!-- agam:bookmark {"page":1} -->`:     Bookmark{1, "Tanpa halaman"},
		`- -5 derajat <!-- agam:bookmark {"page":1} -->`:        Bookmark{1, "-5 derajat"},
		`- <!-- agam:bookmark {"page":1} -->`:                   Bookmark{1, ""},
		// links
		nc + "\n[a]( HTTPS://x) ![b](&lt;http://y&gt;) [c](mailto:z) [d](#e) f](g": PageNote{1, "[a]( HTTPS://x) ![b](<http://y>) [c](mailto:z) [d](#e) f](g"},
	} {
		if got, err := decodeOne(t, body); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%q:\n got %+v, %v\nwant %+v", body, got, err, want)
		}
	}
}

func TestNotItems(t *testing.T) {
	f := mustDecode(t, []byte(front+"<!-- agam -->\n<!-- agam: x -->\n<!-- agam:Note {} -->\n<!-- agam:note {\"page\":1}\n-->\nagam:note\n"))
	if len(f.Items)+len(f.Errors) != 0 {
		t.Errorf("got %+v %+v", f.Items, f.Errors)
	}
}

func TestItemErrors(t *testing.T) {
	hl := func(payload string) string { return "> q\n<!-- agam:highlight " + payload + " -->" }
	rects := func(r string) string { return hl(`{"page":1,"color":"red","rects":` + r + `}`) }
	note := func(body string) string { return "<!-- agam:note {\"page\":1} -->\n" + body }
	label := func(l string) string { return "- Halaman 1 — " + l + ` <!-- agam:bookmark {"page":1} -->` }
	long := strings.Repeat("é", 10_001)

	for body, want := range map[string]Reason{
		// 1
		`x <!-- agam:note {"page":1} -->`:                             ReasonMalformedComment,
		`> <!-- agam:highlight {"page":1} -->`:                        ReasonMalformedComment,
		`<!-- agam:note {"page":1} --> <!-- agam:note {"page":1} -->`: ReasonMalformedComment,
		`Halaman 1 <!-- agam:bookmark {"page":1} -->`:                 ReasonMalformedComment,
		`1. Halaman 1 <!-- agam:bookmark {"page":1} -->`:              ReasonMalformedComment,
		`- Halaman 1 <!-- agam:bookmark {"page":1} --> x`:             ReasonMalformedComment,
		`<!-- agam:drawing {} --> x`:                                  ReasonMalformedComment,
		`<!-- agam:note [1] --> x`:                                    ReasonMalformedComment,
		`<!-- agam:note {"a":{"page":2}} --> x`:                       ReasonMalformedComment,
		// 2
		`x <!-- agam:drawing {} -->`: ReasonUnknownKind,
		// 3
		`<!-- agam:note -->`:               ReasonMalformedJSON,
		`<!-- agam:note null -->`:          ReasonMalformedJSON,
		`<!-- agam:note [{"page":1}] -->`:  ReasonMalformedJSON,
		`<!-- agam:note {"page":1} {} -->`: ReasonMalformedJSON,
		hl(`{"page":1,"color":"red"`):      ReasonMalformedJSON,
		// 4
		`<!-- agam:note {} -->`:                               ReasonInvalidPage,
		`<!-- agam:note {"PAGE":1} -->`:                       ReasonInvalidPage,
		`<!-- agam:note {"page":-1} -->`:                      ReasonInvalidPage,
		`<!-- agam:note {"page":1.5} -->`:                     ReasonInvalidPage,
		`<!-- agam:note {"page":null} -->`:                    ReasonInvalidPage,
		`<!-- agam:note {"page":"1"} -->`:                     ReasonInvalidPage,
		`<!-- agam:note {"page":99999999999999999999999} -->`: ReasonInvalidPage,
		// 5
		hl(`{"page":1}`):               ReasonInvalidColor,
		hl(`{"page":1,"color":null}`):  ReasonInvalidColor,
		hl(`{"page":1,"color":"Red"}`): ReasonInvalidColor,
		// 6
		hl(`{"page":1,"color":"red"}`): ReasonInvalidRects,
		rects(`null`):                  ReasonInvalidRects,
		rects(`[]`):                    ReasonInvalidRects,
		rects(`[null]`):                ReasonInvalidRects,
		rects(`[[0,0,null,0]]`):        ReasonInvalidRects,
		rects(`[[0,0,0,0,0]]`):         ReasonInvalidRects,
		rects(`[[0,0,0,1e999]]`):       ReasonInvalidRects,
		rects(`[[-0.1,0,0,0]]`):        ReasonInvalidRects,
		rects(`[[0.5,0,0.500002,0]]`):  ReasonInvalidRects,
		rects(`[[0,0.5,0,0.500002]]`):  ReasonInvalidRects,
		rects("[" + strings.Repeat("[0,0,0,0],", 200) + "[0,0,0,0]]"): ReasonInvalidRects,
		// 7
		">\n> \n" + strings.TrimPrefix(rects(`[[0,0,1,1]]`), "> q\n"): ReasonMissingQuote,
		note(" \n\t\n"): ReasonEmptyBody,
		// 8
		note("a </b>"):                         ReasonUnsafeContent,
		note("a <!-- x -->"):                   ReasonUnsafeContent,
		note("a <?php"):                        ReasonUnsafeContent,
		note("<https://example.com>"):          ReasonUnsafeContent,
		note("[a](foo)"):                       ReasonUnsafeContent,
		note("[a]()"):                          ReasonUnsafeContent,
		note("[a](//host)"):                    ReasonUnsafeContent,
		note("[a](https://x) [b](\n/y)"):       ReasonUnsafeContent,
		note("[a](&lt;javascript:x&gt;)"):      ReasonUnsafeContent,
		note("[a](&lt; javascript:x&gt;)"):     ReasonUnsafeContent,
		note("[a](vbscript:x) " + long):        ReasonUnsafeContent, // before 9
		label("[a](x)"):                        ReasonUnsafeContent,
		"> f[i](x)" + rects(`[[0,0,1,1]]`)[3:]: ReasonUnsafeContent,
		// 9
		note(long):                                   ReasonContentTooLong,
		label(strings.Repeat("x", 201)):              ReasonContentTooLong,
		"> " + long + rects(`[[0,0,1,1]]`)[3:]:       ReasonContentTooLong,
		rects(`[[0,0,1,1]]`) + "\n**Note:** " + long: ReasonContentTooLong,
	} {
		got, err := decodeOne(t, body)
		if err == nil || err.Reason != want {
			t.Errorf("%.120q: got %+v, %v, want %s", body, got, err, want)
		}
	}

	for _, body := range []string{
		note(strings.Repeat("&lt;", 10_000)), // the limit counts unescaped code points
		label(strings.Repeat("é", 200)),
		rects(`[[0.5,0,0.5000005,0]]`),
		rects("[" + strings.Repeat("[0,0,0,0],", 199) + "[0,0,0,0]]"),
		note("a < b, x<1 & y"),
	} {
		if _, err := decodeOne(t, body); err != nil {
			t.Errorf("%.80q: %v", body, err)
		}
	}
}

func TestPreview(t *testing.T) {
	for in, want := range map[string]string{
		"  a\n\n b\u00a0c ":             "a b c",
		strings.Repeat("é", 120):        strings.Repeat("é", 120),
		strings.Repeat("é", 121):        strings.Repeat("é", 120) + "…",
		strings.Repeat("a", 119) + " b": strings.Repeat("a", 119) + " …",
	} {
		if got := (Item{Annotation: PageNote{Body: in}}).Preview(); got != want {
			t.Errorf("%q: got %q", in, got)
		}
	}
}

// Files just under the size limit that are built to be slow must not be. The
// limit is far above the normal time (see BenchmarkDecodeHostile) because CI
// runs this with the race detector on shared machines.
func TestHostileInputIsFast(t *testing.T) {
	for name, data := range hostileFiles() {
		start := time.Now()
		_, err := Decode(data)
		if d := time.Since(start); d > 20*time.Second {
			t.Errorf("%s: took %v", name, d)
		}
		if errors.Is(err, ErrTooLarge) {
			t.Errorf("%s: too large to be a useful test", name)
		}
	}
}

func BenchmarkDecodeHostile(b *testing.B) {
	for name, data := range hostileFiles() {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				_, _ = Decode(data)
			}
		})
	}
}

func hostileFiles() map[string][]byte {
	const room = MaxBytes - 1024
	fill := func(s string) string { return strings.Repeat(s, room/len(s)) }
	body := func(s string) []byte { return []byte(front + s) }
	yaml := func(s string) []byte { return []byte(strings.Replace(front, "\n---", "\n"+s+"\n---", 1)) }

	bomb := "a0: &a0 [x,x,x,x,x,x,x,x,x]\n"
	for i := range 30 {
		p, n := string(rune('A'+i)), string(rune('A'+i+1))
		if i == 0 {
			p = "a0"
		}
		bomb += "k" + n + ": &" + n + " [" + strings.Repeat("*"+p+",", 9) + "]\n"
	}
	return map[string][]byte{
		"unclosed comments, one line":   body(fill(`<!-- agam:note {"page":1} `)),
		"unclosed comments, many lines": body(fill("<!-- agam:note {\n")),
		"unclosed comment, spaces":      body("<!-- agam:note " + fill(" ")),
		"comment openings":              body(fill("<!-- ") + "agam:"),
		"closed comments, one line":     body(fill(`<!-- agam:note {} -->`)),
		"unknown kinds":                 body(fill("<!-- agam:a -->\n")),
		"highlights, blank lines":       body(fill("> a\n<!-- agam:highlight {} -->\n\n\n\n")),
		"one long quote":                body(fill("> a\n") + "<!-- agam:highlight {} -->"),
		"newlines":                      body(fill("\n")),
		"links":                         body("<!-- agam:note {\"page\":1} -->\n" + fill("](#") + ")"),
		"links with spaces":             body("<!-- agam:note {\"page\":1} -->\n" + fill("](#"+strings.Repeat(" ", 1000)) + ")"),
		"nested JSON":                   body("<!-- agam:note " + fill("[") + " -->"),
		"nested JSON, malformed":        body(`<!-- agam:note {"a":` + fill("[") + " --> x"),
		"many rects":                    body("> a\n" + `<!-- agam:highlight {"page":1,"color":"red","rects":[` + fill("[0,0,0,0],") + "[0,0,0,0]]} -->"),
		"backslashes":                   body("<!-- agam:note {\"page\":1} -->\n" + fill(`\`) + "#"),
		"YAML alias bomb":               yaml(bomb),
		"YAML nested flow":              yaml("a: " + fill("[")),
		"YAML nested flow maps":         yaml("a: " + fill("{a: ")),
		"YAML nested blocks":            yaml(fill("- ")),
		"YAML many keys":                yaml(fill("? a\n")),
		"YAML many distinct keys":       yaml(manyKeys(room)),
		"YAML aliases":                  yaml("a: &a x\nb: [" + fill("*a,") + "]"),
		"YAML unclosed string":          yaml(`a: "` + fill(`\n`)),
		"YAML unclosed quotes":          yaml(fill("a: '\n")),
		"YAML comments":                 yaml(fill("#\n")),
		"YAML flow keys":                yaml("a: {" + fill("a,")),
		"YAML long plain scalar":        yaml("a: " + fill("x ")),
	}
}

func manyKeys(size int) string {
	var b strings.Builder
	for i := 0; b.Len() < size-20; i++ {
		b.WriteString("k" + strings.Repeat("z", i%7) + string(rune('a'+i%26)) + ": 1\n")
	}
	return b.String()
}
