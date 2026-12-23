package mdcodec

import (
	"errors"
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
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
		t.Errorf("exactly at the limit: %v", err)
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
	quote := func(q string) string {
		return "> " + q + "\n<!-- agam:highlight {\"page\":1,\"color\":\"red\",\"rects\":[[0,0,1,1]]} -->"
	}
	hlNote := func(n string) string { return quote("q") + "\n**Note:** " + n }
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
		note("a </b>"):                      ReasonUnsafeContent,
		note("a <!-- x -->"):                ReasonUnsafeContent,
		note("a <?php"):                     ReasonUnsafeContent,
		note("<https://example.com>"):       ReasonUnsafeContent,
		note("[a](foo)"):                    ReasonUnsafeContent,
		note("[a]()"):                       ReasonUnsafeContent,
		note("[a](//host)"):                 ReasonUnsafeContent,
		note("[a](https://x) [b](\n/y)"):    ReasonUnsafeContent,
		note("[a](&lt;javascript:x&gt;)"):   ReasonUnsafeContent,
		note("[a](&lt; javascript:x&gt;)"):  ReasonUnsafeContent,
		note("[a](vbscript:x) " + long):     ReasonUnsafeContent, // before 9
		note("[a](&amp;#106;avascript:x)"):  ReasonUnsafeContent,
		hlNote("[a](foo)"):                  ReasonUnsafeContent,
		hlNote("[a](JavaScript:x)"):         ReasonUnsafeContent,
		hlNote("[a](&lt;javascript:x&gt;)"): ReasonUnsafeContent,
		hlNote("x\n![a](&lt;data:x&gt;)"):   ReasonUnsafeContent,
		hlNote("<b>x"):                      ReasonUnsafeContent,
		quote("f[i](x) <b>x"):               ReasonUnsafeContent,
		quote("a </b>"):                     ReasonUnsafeContent,
		quote("a <!-- x -->"):               ReasonUnsafeContent,
		quote("[a](<javascript:x>)"):        ReasonUnsafeContent, // as HTML
		label("f[i](x) <b>x"):               ReasonUnsafeContent,
		label("a </b>"):                     ReasonUnsafeContent,
		label("a <!-- x -->"):               ReasonUnsafeContent,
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
		// quotes and labels are plain text, not Markdown
		quote("f[i](x)"), quote("[a](javascript:x)"), quote("[a](&lt;javascript:x&gt;)"),
		label("f[i](x)"), label("[a](javascript:x)"), label("[a](&lt;javascript:x&gt;)"),
		quote("f[i](x)") + "\n**Note:** [a](https://x)",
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

// Files up to the size limit that are built to be expensive must not be. The
// worst ones measured take 52 MB, with and without the race detector: a file of
// nothing but broken comments, whose errors are all kept. The time limit is far
// above the normal time (see BenchmarkDecodeHostile) because CI runs this with
// the race detector on shared machines.
func TestHostileInputIsCheap(t *testing.T) {
	const maxPeak = 70 << 20
	for name, data := range hostileFiles() {
		start := time.Now()
		var err error
		peak := peakHeap(func() any {
			var f *File
			f, err = Decode(data)
			return f
		})
		t.Logf("%s: peak %d MB, %v", name, peak>>20, time.Since(start).Round(time.Millisecond))
		if d := time.Since(start); d > 20*time.Second {
			t.Errorf("%s: took %v", name, d)
		}
		if peak > maxPeak {
			t.Errorf("%s: peak %d MB, limit %d MB", name, peak>>20, maxPeak>>20)
		}
		if errors.Is(err, ErrTooLarge) {
			t.Errorf("%s: too large to be a useful test", name)
		}
		if name == "YAML alias bomb" && err != nil { // it must be parsed to prove anything
			t.Errorf("%s: %v", name, err)
		}
		if tooBig := strings.HasSuffix(name, ", whole file"); tooBig != isFrontMatterTooLarge(err) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// peakHeap returns the most memory that f and its result keep alive at a time,
// in addition to what is there before. Garbage does not count, so the result
// does not depend on when the collector runs: it runs after every 5% of growth
// here, and the live heap it finds is what is compared. A peak between two
// collections can be missed, but not by more than that.
func peakHeap(f func() any) int64 {
	defer debug.SetGCPercent(debug.SetGCPercent(5))
	live := func() int64 {
		s := []metrics.Sample{{Name: "/gc/heap/live:bytes"}}
		metrics.Read(s)
		return int64(s[0].Value.Uint64())
	}
	runtime.GC()
	before := live()
	peak := before
	stop, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			peak = max(peak, live())
			select {
			case <-stop:
				return
			case <-time.After(200 * time.Microsecond):
			}
		}
	}()
	result := f()
	runtime.GC()
	close(stop)
	<-stopped
	peak = max(peak, live())
	runtime.KeepAlive(result)
	return peak - before
}

func isFrontMatterTooLarge(err error) bool {
	var fe *FileError
	return errors.Is(err, ErrInvalidFormat) && errors.As(err, &fe) && strings.Contains(fe.Message, "64 KB")
}

func TestFrontMatterLimit(t *testing.T) {
	const rest = "\n<!-- agam:note {\"page\":1} -->\nIsi."
	// file returns a file whose front-matter, both "---" included, has size bytes.
	file := func(size int, newline string) string {
		head := strings.ReplaceAll(strings.TrimSuffix(front, "---\n")+"z: ", "\n", newline)
		tail := newline + "---"
		return head + strings.Repeat("a", size-len(head)-len(tail)) + tail
	}
	for _, nl := range []string{"\n", "\r\n"} {
		for _, bom := range []string{"", "\uFEFF"} { // the BOM does not count
			for _, end := range []string{rest, strings.ReplaceAll(rest, "\n", "\r\n")} {
				f, err := Decode([]byte(bom + file(maxFrontMatterBytes, nl) + end))
				if err != nil || len(f.Items) != 1 || f.Items[0].Line != 6 {
					t.Errorf("newline %q, BOM %q: at the limit: %+v, %v", nl, bom, f, err)
				}
				if _, err := Decode([]byte(bom + file(maxFrontMatterBytes+1, nl) + end)); !isFrontMatterTooLarge(err) {
					t.Errorf("newline %q, BOM %q: one byte over: %v", nl, bom, err)
				}
			}
		}
	}
	if _, err := Decode([]byte(file(maxFrontMatterBytes, "\n"))); err != nil {
		t.Errorf("at the limit, end of file: %v", err)
	}
	if _, err := Decode([]byte("---\n" + strings.Repeat("a: 1\n", 50_000))); !isFrontMatterTooLarge(err) {
		t.Errorf("never closed: %v", err)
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
	files := map[string][]byte{}
	// A YAML case is used twice: filling the file, and filling the largest
	// front-matter that is still parsed.
	yaml := func(name string, s func(fill func(string) string) string) {
		for size, room := range map[string]int{"whole file": room, "64 KB": maxFrontMatterBytes - len(front) - 32} {
			src := s(func(s string) string { return strings.Repeat(s, room/len(s)) })
			files["YAML "+name+", "+size] = []byte(strings.Replace(front, "\n---", "\n"+src+"\n---", 1))
		}
	}

	bomb := "a0: &a0 [x,x,x,x,x,x,x,x,x]\n"
	for i := range 25 { // anchors A to Z
		p, n := string(rune('A'+i)), string(rune('A'+i+1))
		if i == 0 {
			p = "a0"
		}
		bomb += "k" + n + ": &" + n + " [" + strings.Repeat("*"+p+",", 9) + "]\n"
	}
	maps.Copy(files, map[string][]byte{
		"unclosed comments, one line":   body(fill(`<!-- agam:note {"page":1} `)),
		"unclosed comments, many lines": body(fill("<!-- agam:note {\n")),
		"unclosed comment, spaces":      body("<!-- agam:note " + fill(" ")),
		"comment openings":              body(fill("<!-- ") + "agam:"),
		"closed comments, one line":     body(fill(`<!-- agam:note {} -->`)),
		"unknown kinds":                 body(fill("<!--agam:a-->\n")),
		"malformed comments":            body(fill("<!--agam:a-->x\n")),
		"notes without page":            body(fill("<!--agam:note{}-->\na\n")),
		"highlights, blank lines":       body(fill("> a\n<!-- agam:highlight {} -->\n\n\n\n")),
		"valid bookmarks":               body(fill("- Halaman 1 — a <!-- agam:bookmark {\"page\":1} -->\n")),
		"valid notes":                   body(fill("<!-- agam:note {\"page\":1} -->\na\n")),
		"valid highlights":              body(fill("> a\n<!-- agam:highlight {\"page\":1,\"color\":\"red\",\"rects\":[[0,0,1,1]]} -->\n")),
		"one long quote":                body(fill("> a\n") + "<!-- agam:highlight {} -->"),
		"quote of empty lines":          body(fill(">\n") + "<!-- agam:highlight {} -->"),
		"note of empty lines":           body("<!-- agam:note {\"page\":1} -->\n" + fill("\r\n")),
		"note of short words":           body("<!-- agam:note {\"page\":1} -->\n" + fill("a ")),
		"newlines":                      body(fill("\n")),
		"links":                         body("<!-- agam:note {\"page\":1} -->\n" + fill("](#") + ")"),
		"links with spaces":             body("<!-- agam:note {\"page\":1} -->\n" + fill("](#"+strings.Repeat(" ", 1000)) + ")"),
		"nested JSON":                   body("<!-- agam:note " + fill("[") + " -->"),
		"nested JSON, malformed":        body(`<!-- agam:note {"a":` + fill("[") + " --> x"),
		"many rects":                    body("> a\n" + `<!-- agam:highlight {"page":1,"color":"red","rects":[` + fill("[0,0,0,0],") + "[0,0,0,0]]} -->"),
		"rect with many numbers":        body("> a\n" + `<!-- agam:highlight {"page":1,"color":"red","rects":[[0` + fill(",0") + "]]} -->"),
		"many JSON fields":              body("<!-- agam:note {" + jsonFields(room) + `"page":1} -->`),
		"backslashes":                   body("<!-- agam:note {\"page\":1} -->\n" + fill(`\`) + "#"),
	})
	files["YAML alias bomb"] = []byte(strings.Replace(front, "\n---", "\n"+bomb+"---", 1))
	yaml("nested flow", func(fill func(string) string) string { return "a: " + fill("[") })
	yaml("nested flow maps", func(fill func(string) string) string { return "a: " + fill("{a: ") })
	yaml("nested blocks", func(fill func(string) string) string { return fill("- ") })
	yaml("many keys", func(fill func(string) string) string { return fill("? a\n") })
	yaml("many distinct keys", func(fill func(string) string) string { return manyKeys(len(fill("x"))) })
	yaml("aliases", func(fill func(string) string) string { return "a: &a x\nb: [" + fill("*a,") + "]" })
	yaml("unclosed string", func(fill func(string) string) string { return `a: "` + fill(`\n`) })
	yaml("unclosed quotes", func(fill func(string) string) string { return fill("a: '\n") })
	yaml("comments", func(fill func(string) string) string { return fill("#\n") })
	yaml("flow keys", func(fill func(string) string) string { return "a: {" + fill("a,") })
	yaml("long plain scalar", func(fill func(string) string) string { return "a: " + fill("x ") })
	return files
}

func jsonFields(size int) string {
	var b strings.Builder
	for i := 0; b.Len() < size-40; i++ {
		fmt.Fprintf(&b, `"%x":1,`, i)
	}
	return b.String()
}

func manyKeys(size int) string {
	var b strings.Builder
	for i := 0; b.Len() < size-20; i++ {
		b.WriteString("k" + strings.Repeat("z", i%7) + string(rune('a'+i%26)) + ": 1\n")
	}
	return b.String()
}

// The hand-written line matchers must agree with the regular expressions of
// testdata/annotations/README.md.
func FuzzLineMatchers(f *testing.F) {
	for _, s := range append([]string{
		`<!-- agam:note {"page":1} -->`, `x<!--agam:a--> y -->`, "<!-- <!-- agam: <!-- agam:B <!--\t agam:c_d1 -->", "<!-- agam:a",
		"###### x", "####### x", "#", "#\t", "#x", "#\u00a0", "- Halaman 5 — x", "* Halaman 5-", "+ - – x", "-  Halaman x", "-", "- ", "- Halaman 5x \u00a0- y",
		"   >", "    >", "\t>", "  x>", "#\v", "-\vx", "- \vx", "<!--\vagam:a -->",
	}, hard...) {
		f.Add(s)
	}
	comments := regexp.MustCompile(`<!--\s*agam:([a-z_]+)\s*(.*?)\s*-->`)
	opening := regexp.MustCompile(`<!--\s*agam:`)
	heading := regexp.MustCompile(`^#{1,6}(\s|$)`)
	quote := regexp.MustCompile(`^ {0,3}>`)
	listItem := regexp.MustCompile(`^\s*[-*+]\s+(.*)$`)
	page, dash := regexp.MustCompile(`^Halaman \d+`), regexp.MustCompile(`^\s*[—–-](\s+|$)`)
	f.Fuzz(func(t *testing.T, line string) {
		if strings.Contains(line, "\n") {
			return
		}
		c, ok := findComment(line)
		if m := comments.FindStringSubmatchIndex(line); ok != (m != nil) {
			t.Errorf("findComment(%q) = %v", line, ok)
		} else if ok && (c.before != line[:m[0]] || c.name != line[m[2]:m[3]] ||
			c.payload != strings.TrimSpace(line[m[4]:m[5]]) || c.after != line[m[1]:]) {
			t.Errorf("findComment(%q) = %+q", line, c)
		}
		if _, _, ok := cutOpening(line, 0); ok != opening.MatchString(line) {
			t.Errorf("cutOpening(%q) = %v", line, ok)
		}
		label, ok := bookmarkLabel(line)
		if m := listItem.FindStringSubmatch(line); ok != (m != nil) {
			t.Errorf("bookmarkLabel(%q) = %v", line, ok)
		} else if ok {
			want := page.ReplaceAllString(strings.TrimSpace(m[1]), "")
			if want = strings.TrimSpace(dash.ReplaceAllString(want, "")); label != want {
				t.Errorf("bookmarkLabel(%q) = %q, want %q", line, label, want)
			}
		}
		if isHeading(line) != heading.MatchString(line) || isQuoteLine(line) != quote.MatchString(line) {
			t.Errorf("isHeading or isQuoteLine is wrong for %q", line)
		}
	})
}
