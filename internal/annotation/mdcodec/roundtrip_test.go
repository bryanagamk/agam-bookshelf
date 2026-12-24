package mdcodec

import (
	"fmt"
	"math"
	"math/rand/v2"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

var meta = Meta{BookTitle: "Judul", BookSHA256: bookSHA, ExportedBy: "Budi", ExportedAt: time.Unix(0, 0)}

func mustEncode(t testing.TB, m Meta, b []Bookmark, h []Highlight, n []PageNote) []byte {
	t.Helper()
	data, err := Encode(m, b, h, n)
	if err != nil {
		t.Fatalf("Encode: %v", err)
	}
	return data
}

// hard holds text fragments that have a meaning in the format, in Markdown or
// in the escaping rules.
var hard = []string{
	"#", "# x", "#x", `\#`, `\\# x`, `\`, "####### ", ">", "> x", "   > x", "<", "&", "&lt;", "&amp;lt;", "&amp;amp;gt;", "&quot;",
	"-->", "<!--", `<!-- agam:note {"page":1} -->`, "<!-- agam:", "agam:bookmark", "**Note:**", "**Note:** x", "---",
	"## Halaman 3", "Halaman 3", "Halaman ", "—", "–", "- ", "* ", "1. ", "## Bookmarks",
	"\n", "\n\n", "\r\n", "\r", "\r\r\n", " ", "\t", "    ", "\u00a0", "\u2028", "\u0085", "\ufeff", "\x00", "\v",
	"é", "e\u0301", "日本語", "👩‍👩‍👧", "\u202e", "<script>alert(1)</script>", "List<String>",
	"[a](https://x.id/a?b=1&c=2)", "[a](<https://x.id/a b>)", "[a](\n#b)", "![a](HTTP://x)", "f[i](x)", "[a](javascript:x)", "[a](<data:x>)", "[", "]", "(", ")", "`", "a", "kata biasa",
}

func randomText(r *rand.Rand) string {
	var b strings.Builder
	for range r.IntN(12) {
		b.WriteString(hard[r.IntN(len(hard))])
	}
	return b.String()
}

func randomRects(r *rand.Rand) []Rect {
	rects := make([]Rect, 1+r.IntN(3))
	for i := range rects {
		x, y := r.Float64(), r.Float64()
		rects[i] = Rect{x, y, (1 - x) * r.Float64(), (1 - y) * r.Float64()}
		if r.IntN(4) == 0 {
			rects[i] = Rect{math.SmallestNonzeroFloat64, 1e-7, 1, math.Nextafter(1, 0)}
		}
	}
	return rects
}

// TestRoundTripRandom checks Decode(Encode(x)) == x for whole files, including
// the item order and exact rects. Texts are normalised first, and texts that are
// not importable (empty, a note with an unsafe link) are replaced.
func TestRoundTripRandom(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	text := func(normalize func(string) string, optional bool) string {
		for {
			if s := normalize(randomText(r)); s != "" || optional {
				return s
			}
		}
	}
	note := func(optional bool) string {
		for {
			if s := text(NormalizeText, optional); !HasUnsafeLink(s) {
				return s
			}
		}
	}
	for i := range 2_000 {
		var want []Annotation
		var highlights []Highlight
		var notes []PageNote
		var bookmarks []Bookmark
		page := 0
		for range r.IntN(4) { // built in file order: by page, then position
			page += 1 + r.IntN(3)
			for j := range r.IntN(3) {
				rects := randomRects(r)
				rects[0] = Rect{r.Float64() / 2, float64(j)/4 + r.Float64()/8, 0.1, 0.1}
				h := Highlight{page, Colors[r.IntN(4)], rects, text(NormalizeText, false), note(true)}
				highlights, want = append(highlights, h), append(want, h)
			}
			for range r.IntN(3) {
				n := PageNote{page, note(false)}
				notes, want = append(notes, n), append(want, n)
			}
		}
		for p := range r.IntN(3) {
			b := Bookmark{p + 1, text(NormalizeLabel, true)}
			bookmarks, want = append(bookmarks, b), append(want, b)
		}
		m := Meta{randomText(r), bookSHA, randomText(r), time.Unix(r.Int64N(1e9), 0)}

		// The order of highlights and bookmarks in the input must not matter.
		r.Shuffle(len(highlights), func(i, j int) { highlights[i], highlights[j] = highlights[j], highlights[i] })
		r.Shuffle(len(bookmarks), func(i, j int) { bookmarks[i], bookmarks[j] = bookmarks[j], bookmarks[i] })
		data := mustEncode(t, m, bookmarks, highlights, notes)
		f := mustDecode(t, data)

		var got []Annotation
		for _, it := range f.Items {
			got = append(got, it.Annotation)
		}
		if len(f.Errors) > 0 || !reflect.DeepEqual(got, want) {
			t.Fatalf("iteration %d: errors %v\n got %+q\nwant %+q\nfile:\n%s", i, f.Errors, got, want, data)
		}
		if h := (Header{1, bookSHA, m.BookTitle, m.ExportedBy, m.ExportedAt.UTC().Format(time.RFC3339)}); f.Header != h {
			t.Fatalf("iteration %d: header\n got %#v\nwant %#v", i, f.Header, h)
		}
	}
}

// What does not survive a round trip unchanged. This is the documented
// normalisation; everything else is covered by the tests above and below.
func TestNormalisation(t *testing.T) {
	for in, want := range map[string]string{
		" \n\u00a0a \n b\t\n": "a \n b",
		"a\r\nb\r\r\nc\rd":    "a\nb\nc\rd",
		"a\xffb":              "a\uFFFDb",
		"\t\r\n":              "",
	} {
		if got := NormalizeText(in); got != want {
			t.Errorf("NormalizeText(%q) = %q, want %q", in, got, want)
		}
	}
	if got := NormalizeLabel(" a\r\nb\nc\rd\xff "); got != "a b c d\uFFFD" {
		t.Errorf("NormalizeLabel: %q", got)
	}

	// Blank texts: the note disappears, the others cannot be imported.
	f := mustDecode(t, mustEncode(t, meta, nil,
		[]Highlight{{1, "red", []Rect{{0, 0, 0, 0}}, "q", " \n"}, {2, "red", []Rect{{0, 0, 0, 0}}, " ", ""}},
		[]PageNote{{3, "\n"}}))
	if len(f.Items) != 1 || f.Items[0].Annotation.(Highlight).Note != "" ||
		len(f.Errors) != 2 || f.Errors[0].Reason != ReasonMissingQuote || f.Errors[1].Reason != ReasonEmptyBody {
		t.Errorf("blank texts: %+v %v", f.Items, f.Errors)
	}
	// Negative zero.
	z := math.Copysign(0, -1)
	f = mustDecode(t, mustEncode(t, meta, nil, []Highlight{{1, "red", []Rect{{z, z, z, z}}, "q", ""}}, nil))
	if v := f.Items[0].Annotation.(Highlight).Rects[0][0]; math.Signbit(v) {
		t.Error("negative zero survived")
	}
}

func TestEncodeErrors(t *testing.T) {
	if _, err := Encode(Meta{BookSHA256: "x"}, nil, nil, nil); err == nil {
		t.Error("invalid hash accepted")
	}
	if _, err := Encode(meta, nil, []Highlight{{1, "red", []Rect{{math.NaN()}}, "q", ""}}, nil); err == nil {
		t.Error("NaN accepted")
	}
	// A bad colour cannot break out of the comment.
	f := mustDecode(t, mustEncode(t, meta, nil, []Highlight{{Page: 1, Color: `--><script>`, Quote: "q"}}, nil))
	if len(f.Errors) != 1 || f.Errors[0].Reason != ReasonInvalidColor {
		t.Errorf("bad colour: %+v", f.Errors)
	}
}

// Encode must never write front-matter that Decode rejects for its size.
func TestLargestFrontMatter(t *testing.T) {
	for _, char := range []string{"\x00", "\x7f", "\u0085", "\u2028", "\uffff", `"`, `\`, "\n", "\U0001F469", "\xff", "é"} {
		// The longest values the API accepts survive unchanged.
		m := meta
		m.BookTitle, m.ExportedBy = strings.Repeat(char, 500), strings.Repeat(char, 50)
		h := mustDecode(t, mustEncode(t, m, nil, nil, nil)).Header
		if valid := strings.ToValidUTF8(char, "\uFFFD"); char != "\xff" &&
			(h.BookTitle != strings.Repeat(valid, 500) || h.ExportedBy != strings.Repeat(valid, 50)) {
			t.Errorf("%q: title or name changed", char)
		}
		// Anything longer is cut off, never rejected.
		m.BookTitle, m.ExportedBy = strings.Repeat(char, MaxBytes), strings.Repeat(char, MaxBytes)
		data := mustEncode(t, m, nil, nil, nil)
		mustDecode(t, data)
		if size := strings.Index(string(data), "\n---\n") + 4; size > maxFrontMatterBytes/4 {
			t.Errorf("%q: front-matter of %d bytes", char, size)
		}
	}
}

func TestEncodeKeepsInput(t *testing.T) {
	h := []Highlight{{Page: 2, Rects: []Rect{{math.Copysign(0, -1)}}}, {Page: 1}}
	mustEncode(t, meta, nil, h, nil)
	if h[0].Page != 2 || !math.Signbit(h[0].Rects[0][0]) {
		t.Error("Encode changed its input")
	}
}

// FuzzRoundTrip puts one arbitrary string in every text position and predicts
// the outcome of the import exactly.
func FuzzRoundTrip(f *testing.F) {
	for _, s := range hard {
		f.Add(s, 0.1, 0.2)
	}
	f.Add(strings.Join(hard, ""), 0.0, 1.0)
	f.Add("[a](x)", 1e-300, 0.3)
	f.Fuzz(func(t *testing.T, s string, x, y float64) {
		if !(x >= 0 && x <= 1 && y >= 0 && y <= 1) {
			x, y = 0.1, 0.2
		}
		x, y = x+0, y+0
		rects := []Rect{{x, y, 1 - x, 1 - y}}
		text, label := NormalizeText(s), NormalizeLabel(s)
		want := []Annotation{
			Highlight{1, "red", rects, text, ""}, Highlight{2, "blue", rects, "q", text}, PageNote{3, text}, Bookmark{4, label},
		}
		data := mustEncode(t, Meta{s, bookSHA, s, time.Unix(0, 0)}, []Bookmark{{4, s}},
			[]Highlight{{1, "red", rects, s, ""}, {2, "blue", rects, "q", s}}, []PageNote{{3, s}})
		if len(data) > MaxBytes {
			t.Skip()
		}
		file := mustDecode(t, data)
		if valid := strings.ToValidUTF8(clip(s), "\uFFFD"); file.Header.BookTitle != valid || file.Header.ExportedBy != valid {
			t.Errorf("header: got title %+q, exported by %+q, want %+q", file.Header.BookTitle, file.Header.ExportedBy, valid)
		}
		if n := len(file.Items) + len(file.Errors); n != 4 {
			t.Fatalf("%d entries, want 4\n%s", n, data)
		}
		got := map[int]Annotation{}
		for _, it := range file.Items {
			got[it.Annotation.PageNumber()] = it.Annotation
		}
		failed := map[int]Reason{}
		for _, e := range file.Errors {
			failed[e.Page] = e.Reason
		}
		reason := func(s string, limit int, empty Reason, isNote bool) Reason {
			switch {
			case s == "":
				return empty
			case isNote && HasUnsafeLink(s):
				return ReasonUnsafeContent
			case utf8.RuneCountInString(s) > limit:
				return ReasonContentTooLong
			}
			return ""
		}
		for i, r := range []Reason{
			reason(text, maxTextChars, ReasonMissingQuote, false), reason(text, maxTextChars, "", true),
			reason(text, maxTextChars, ReasonEmptyBody, true), reason(label, maxLabelChars, "", false),
		} {
			if failed[i+1] != r {
				t.Errorf("item %d of %q: reason %q, want %q", i+1, s, failed[i+1], r)
			} else if r == "" && !reflect.DeepEqual(got[i+1], want[i]) {
				t.Errorf("item %d:\n got %+q\nwant %+q", i+1, fmt.Sprint(got[i+1]), fmt.Sprint(want[i]))
			}
		}
	})
}

// FuzzDecode feeds arbitrary bytes: no panic, consistent results, and whatever
// is accepted survives an export and another import.
func FuzzDecode(f *testing.F) {
	for _, name := range []string{"valid-basic.md", "valid-edited-by-human.md", "mixed-invalid.md", "malicious.md", "wrong-version.md"} {
		f.Add(fixture(f, name))
	}
	f.Add([]byte("---\na: &a [*a]\n---"))
	f.Add([]byte(front + "- Halaman 1 \r— x\ry <!-- agam:bookmark {\"page\":1} -->"))
	f.Fuzz(func(t *testing.T, data []byte) {
		file, err := Decode(data)
		if err != nil {
			return
		}
		lines := strings.Count(string(data), "\n") + 1
		for _, e := range file.Errors {
			// The shortest valid front-matter is one line of flow YAML.
			if e.Line < 4 || e.Line > lines || e.Reason == "" || e.Message == "" || e.Page < 0 ||
				utf8.RuneCountInString(e.Preview) > maxPreviewChars+1 {
				t.Fatalf("bad error %+v", e)
			}
		}
		b, h, n := split(file.Items)
		again := mustEncode(t, meta, b, h, n)
		if len(again) > MaxBytes {
			return
		}
		second := mustDecode(t, again)
		if len(second.Errors) > 0 || len(second.Items) != len(file.Items) {
			t.Fatalf("re-import: %d items, want %d, errors %v", len(second.Items), len(file.Items), second.Errors)
		}
		b2, h2, n2 := split(second.Items)
		if third := mustEncode(t, meta, b2, h2, n2); string(third) != string(again) {
			t.Fatalf("not stable:\n%s\n---\n%s", again, third)
		}
	})
}
