package catalog

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

func TestMatchQuery(t *testing.T) {
	for in, want := range map[string]string{
		"":                       "",
		" \t\n\u00a0\u3000":      "",
		`"`:                      "",
		`"" * - : ( ) ^ + { } ,`: "",
		"🙂 —":                    "",
		"clean":                  `"clean"*`,
		"  clean   arch ":        `"clean"* "arch"*`,
		`"clean arch"`:           `"""clean"* "arch"""*`,
		"title:clean":            `"title:clean"*`,
		"NOT a* OR b":            `"NOT"* "a*"* "OR"* "b"*`,
		"a\x00b\x1fc":            `"a"* "b"* "c"*`,
		"a\xff\xfeb":             `"a"* "b"*`,
		"ars Arsitek ars":        `"Arsitek"*`,
		"sama SAMA":              `"sama"*`,
		"a b c d e f g h":        `"a"* "b"* "c"* "d"* "e"* "f"* "g"* "h"*`,
		"a b c d e f g h i j":    `"a"* "b"* "c"* "d"* "e"* "f"* "g"* "h"*`,
		"x satu ii dua i tiga empat lima enam tujuh": `"empat"* "tujuh"* "satu"* "tiga"* "lima"* "enam"* "dua"* "ii"*`,
		"日本 語": `"日本"* "語"*`,
	} {
		if got := matchQuery(in); got != want {
			t.Errorf("matchQuery(%q) = %s, want %s", in, got, want)
		}
	}
}

func TestSearch(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	list := addBooks(t, d,
		testBook{Title: "Clean Architecture", Description: "Tentang bahasa C dan e-book", Authors: []string{"Robert C. Martin"}, Tags: []string{"pemrograman"}},
		testBook{Title: "Élan Vital", Description: "clean", Series: "Filsafat Dasar"},
		testBook{Title: "日本語 入門", Description: "NOT OR AND NEAR title"},
		testBook{Title: "Cafe\u0301 Москва"})
	arch, elan, japan, cafe := list[0], list[1], list[2], list[3]
	for _, c := range []struct {
		q    string
		want []int64
	}{
		{"arch", []int64{arch}},
		{"CLEAN", []int64{arch, elan}}, // the title counts more than the description
		{"clean arch", []int64{arch}},
		{"arch clean", []int64{arch}},
		{"lean", nil}, // not the beginning of a word
		{"martin", []int64{arch}},
		{"pemro", []int64{arch}},
		{"filsa", []int64{elan}},
		{"elan", []int64{elan}},
		{"ÉLA", []int64{elan}},
		{"café", []int64{cafe}},
		{"cafe", []int64{cafe}},
		{"моск", []int64{cafe}},
		{"日本", []int64{japan}},
		{"e-book", []int64{arch}},
		{"book-e", nil},
		{`"clean" (arch*`, []int64{arch}},
		{"clean -arch", []int64{arch}}, // not "without arch"
		{"clean NOT arch", nil},        // NOT is a word
		{"elan OR arch", nil},
		{"not near", []int64{japan}},
		{"title:clean", nil},
		{"title", []int64{japan}},
		{"clean ***", []int64{arch, elan}},
		{"***", nil},
		{"   ", []int64{cafe, japan, elan, arch}}, // no search
	} {
		wantIDs(t, "q="+c.q, search(t, h, "q", c.q), c.want...)
	}
	dbtest.CheckFTS(t, d)
}

func TestRelevance(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	long := strings.Repeat("kata ", 130)
	want := addBooks(t, d,
		testBook{Title: "Laut Biru", Authors: []string{"Laut Biru"}},
		testBook{Title: "Biru Laut"},
		testBook{Title: "Laut yang Biru"},
		testBook{Title: "Laut dan Langit yang Sangat Biru"},
		testBook{Title: long + "laut biru"},
		testBook{Title: "Laut Lepas", Series: "Biru"},
		testBook{Title: "Hujan", Authors: []string{"Biru Laut"}},
		testBook{Title: "Gunung", Tags: []string{"laut", "biru"}},
		testBook{Title: "Laut", Description: "biru"},
		testBook{Title: "Hutan", Tags: []string{"laut"}, Description: "biru"},
		testBook{Title: "Ombak", Description: strings.Repeat("laut biru ", 20)},
	)
	// Of equals, the newer one comes first.
	want[6], want[7], want[8] = want[8], want[7], want[6]
	wantIDs(t, "laut biru", search(t, h, "q", "laut biru"), want...)
	wantIDs(t, "in pages", ids(pages(t, h, "/books?q=laut+biru", 1)), want...)
	dbtest.CheckFTS(t, d)
}

// hostile are inputs that mean something to FTS5, SQL or a tokenizer.
var hostile = []string{
	`"`, `""`, `"""`, `*`, `-`, `:`, `(`, `)`, `^`, `+`, `{`, `}`, `,`, `'`, `;`, `\`, `%`, `_`, "a*", "*a", "-a", "a-", "a:", ":a", "a:b", "^a", "a^b",
	`"a`, `a"`, `a"b`, "(a", "a)", "()", "{title}:a", "title:a", "- title : a", "NEAR(a b)", "NEAR(a b, 2)", "AND", "OR", "NOT", "a AND", "NOT a", "a OR OR b",
	"books_fts", "a' OR '1'='1", "a\x00b", "\x00", "\x01", "a\r\nb", "\xff", "a\xffb", "\xed\xa0\x80", "\ufeff", "\ufffd", "\u200b", "\u200d", "\u202e",
	"é", "e\u0301", "\u0301", "İ", "ß", "ﬁ", "日本語", "नमस्ते", "العربية", "🙂", "👨‍👩‍👧", "\U000e0001", "\ue000", "\U0010ffff", "½", "٣", "aͣ",
	strings.Repeat("a", 200), strings.Repeat("a ", 100), strings.Repeat(`"`, 200), strings.Repeat("(", 200), strings.Repeat("-a", 100), strings.Repeat("🙂", 200),
	strings.Repeat("é", 200), manyWords(66),
}

func TestHostileInputIsNotAnError(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	// Every input also occurs in a book.
	for _, s := range hostile {
		addBooks(t, d, testBook{Title: "a " + strings.ToValidUTF8(s, ""), Series: s, Authors: []string{s}, Tags: []string{s}})
	}
	for _, s := range hostile {
		for _, params := range [][]string{
			{"q", s}, {"q", s, "sort", "last_read"}, {"q", "a " + strings.TrimSuffix(s, "aa"), "limit", "1"},
			{"series", s}, {"author", s},
		} {
			// Too long for the contract is a 422.
			if rec := get(t, h, 1, "/books?"+query(params...)); rec.Code != http.StatusOK && (rec.Code != 422 || utf8.RuneCountInString(params[1]) <= 200) {
				t.Errorf("%q: status %d: %s", params, rec.Code, rec.Body)
			}
		}
		for _, path := range []string{"/authors?", "/tags?", "/series?"} {
			q := firstRunes(s, 100)
			if rec := get(t, h, 1, path+query("q", q)); rec.Code != http.StatusOK {
				t.Errorf("%s%q: status %d: %s", path, q, rec.Code, rec.Body)
			}
		}
	}
	dbtest.CheckFTS(t, d)
}

func FuzzSearch(f *testing.F) {
	for _, s := range hostile {
		f.Add(s)
	}
	d := dbtest.New(f)
	addBooks(f, d, testBook{Title: "a b c", Description: "d e f"})
	dbtest.CheckFTS(f, d) // searches do not write
	h := newHandler(d)
	f.Fuzz(func(t *testing.T, s string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, request(1, "/books?"+query("q", s)))
		if rec.Code != http.StatusOK && (rec.Code != 422 || utf8.RuneCountInString(s) <= 200) {
			t.Errorf("q=%q: status %d: %s", s, rec.Code, rec.Body)
		}
	})
}
