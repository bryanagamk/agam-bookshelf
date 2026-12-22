package mdcodec

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

const bookSHA = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

func fixture(t testing.TB, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "testdata", "annotations", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func mustDecode(t testing.TB, data []byte) *File {
	t.Helper()
	f, err := Decode(data)
	if err != nil {
		t.Fatalf("Decode: %v", err)
	}
	return f
}

// Expected results: the tables in testdata/annotations/README.md §3.

func TestFixtureItems(t *testing.T) {
	p12 := Highlight{12, "yellow", []Rect{{0.12, 0.34, 0.7, 0.02}}, "Arsitektur yang baik membuat sistem mudah dipahami dan dikembangkan.", "Bandingkan dengan bab 5."}
	p15 := PageNote{15, "Catatan halaman tanpa highlight."}
	p45 := Highlight{45, "green", []Rect{{0.1, 0.52, 0.78, 0.018}, {0.1, 0.545, 0.41, 0.018}}, "Ketergantungan kode sumber harus mengarah ke dalam,\nmenuju kebijakan tingkat tinggi.", ""}
	p45edited := p45
	p45edited.Quote = strings.ReplaceAll(p45.Quote, "\n", " ")

	for name, want := range map[string][]Item{
		"valid-basic.md": {
			{14, p12},
			{20, p15},
			{27, p45},
			{32, Highlight{102, "blue", []Rect{{0.15, 0.61, 0.66, 0.02}}, "Gunakan antarmuka Repository<Order> sebagai port & adapter.", "Poin penting:\n- *dependency inversion*\n- lihat [diagram](https://example.com/diagram)"}},
			{41, Highlight{230, "red", []Rect{{0.2, 0.4, 0.3, 0.021}}, "Framework adalah detail.", ""}},
			{43, PageNote{230, "Catatan kedua di halaman yang sama, **tebal** dan _miring_."}},
			{48, Bookmark{20, "Mulai bab 3"}},
			{49, Bookmark{88, ""}},
		},
		"valid-edited-by-human.md": {
			{22, p12}, {36, p15}, {42, p45edited},
			{50, Bookmark{20, "Mulai bab 3 (label diedit Siti)"}},
			{51, Bookmark{88, ""}},
		},
		"mixed-invalid.md": {
			{14, p12},
			{20, p15},
			{26, Highlight{999, "yellow", []Rect{{0.1, 0.1, 0.5, 0.02}}, "Halaman ini tidak ada di buku (page_count 432).", ""}},
			{66, Highlight{61, "blue", []Rect{{0.2, 0.25, 0.6, 0.02}}, "Kutipan valid di halaman 61.", ""}},
			{75, Bookmark{20, "Mulai bab 3"}},
			{76, Bookmark{500, ""}},
			{78, Bookmark{20, "Duplikat di file yang sama"}},
		},
		"malicious.md": {
			{46, Highlight{18, "green", []Rect{{0.1, 0.5, 0.6, 0.02}}, "Contoh kode: <script>alert(1)</script> ditulis sebagai teks.", ""}},
			{55, PageNote{21, "Kunci JSON tak dikenal diabaikan; note ini tetap milik pengimpor dan privat."}},
		},
	} {
		if got := mustDecode(t, fixture(t, name)).Items; !reflect.DeepEqual(got, want) {
			t.Errorf("%s:\n got %+v\nwant %+v", name, got, want)
		}
	}
}

func TestFixtureErrors(t *testing.T) {
	type e struct {
		line    int
		kind    Kind
		page    int
		reason  Reason
		preview string
	}
	for name, want := range map[string][]e{
		"valid-basic.md":           nil,
		"valid-edited-by-human.md": nil,
		"mixed-invalid.md": {
			{30, KindPageNote, 0, ReasonInvalidPage, "Nomor halaman nol tidak valid."},
			{36, KindHighlight, 50, ReasonInvalidRects, "Lebar rect melewati batas halaman."},
			{39, KindHighlight, 50, ReasonInvalidRects, "Rect hanya berisi tiga angka."},
			{44, KindHighlight, 51, ReasonInvalidColor, "Warna ungu tidak didukung."},
			{49, KindHighlight, 0, ReasonMalformedJSON, "JSON di komentar ini rusak."},
			{53, KindHighlight, 53, ReasonMissingQuote, ""},
			{59, KindPageNote, 54, ReasonEmptyBody, ""},
			{63, "", 0, ReasonUnknownKind, ""},
			{70, KindPageNote, 70, ReasonContentTooLong, strings.Repeat("x", 120) + "…"},
			{77, KindBookmark, 0, ReasonInvalidPage, "Halaman dua"},
		},
		"malicious.md": {
			{14, KindHighlight, 12, ReasonUnsafeContent, "<script>alert('quote')</script>"},
			{19, KindHighlight, 13, ReasonUnsafeContent, "Kutipan aman, tetapi note-nya berbahaya."},
			{25, KindPageNote, 14, ReasonUnsafeContent, "[klik di sini](JaVaScRiPt:alert('link'))"},
			{30, KindPageNote, 15, ReasonUnsafeContent, `<iframe src="https://evil.example"></iframe>`},
			{35, KindPageNote, 16, ReasonMalformedComment, ""},
			{41, KindHighlight, 17, ReasonMalformedComment, ""},
			{51, KindHighlight, 19, ReasonInvalidRects, "Rect berupa string."},
			{60, KindPageNote, 22, ReasonUnsafeContent, "![gambar](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)"},
			{65, KindBookmark, 20, ReasonUnsafeContent, `<b onmouseover="alert(1)">label</b>`},
		},
	} {
		var got []e
		for _, x := range mustDecode(t, fixture(t, name)).Errors {
			got = append(got, e{x.Line, x.Kind, x.Page, x.Reason, x.Preview})
			if x.Message == "" || !strings.Contains(x.Error(), string(x.Reason)) {
				t.Errorf("%s:%d: message %q, error %q", name, x.Line, x.Message, x.Error())
			}
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s:\n got %+v\nwant %+v", name, got, want)
		}
	}
}

func TestFixtureHeaders(t *testing.T) {
	want := Header{1, bookSHA, "<script>alert('judul')</script>", "<img src=x onerror=alert('nama')>", "2026-12-22T10:00:00Z"}
	if got := mustDecode(t, fixture(t, "malicious.md")).Header; got != want {
		t.Errorf("got %+v", got)
	}

	_, err := Decode(fixture(t, "wrong-version.md"))
	var fe *FileError
	if !errors.Is(err, ErrUnsupportedVersion) || !errors.As(err, &fe) || fe.Found != 2 {
		t.Errorf("wrong-version.md: %#v", err)
	}
}

// Encoding what valid-basic.md contains must give that file back, apart from
// its hand-written trailing zeros (0.70).
func TestEncodeMatchesFixture(t *testing.T) {
	file := fixture(t, "valid-basic.md")
	bookmarks, highlights, notes := split(mustDecode(t, file).Items)
	got, err := Encode(Meta{"Clean Architecture", bookSHA, "Budi", time.Date(2026, 12, 22, 17, 0, 0, 0, time.FixedZone("WIB", 7*3600))},
		bookmarks, highlights, notes)
	if err != nil {
		t.Fatal(err)
	}
	want := regexp.MustCompile(`(\.\d*[1-9])0+([,\]])`).ReplaceAll(file, []byte("$1$2"))
	if string(got) != string(want) {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
}

func split(items []Item) (b []Bookmark, h []Highlight, n []PageNote) {
	for _, it := range items {
		switch a := it.Annotation.(type) {
		case Bookmark:
			b = append(b, a)
		case Highlight:
			h = append(h, a)
		case PageNote:
			n = append(n, a)
		}
	}
	return b, h, n
}
