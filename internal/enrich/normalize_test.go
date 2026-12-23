package enrich

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

func TestNormalizeISBN(t *testing.T) {
	for in, want := range map[string]string{
		"0306406152":          "9780306406157",
		"0-306-40615-2":       "9780306406157",
		"080442957X":          "9780804429573",
		"0 8044 2957 x":       "9780804429573",
		"978-0-306-40615-7":   "9780306406157",
		"978–0–306–40615–7":   "9780306406157",
		"9791032305690":       "9791032305690",
		"0306406153":          "", // checksum
		"9780306406158":       "", // checksum
		"4006381333931":       "", // an EAN, but not a book
		"9790060115615":       "", // ISMN
		"X306406152":          "",
		"97803064061X7":       "",
		"030640615":           "",
		"":                    "",
		"٠٣٠٦٤":               "", // 10 bytes
		"9780306406157 (pbk)": "",
	} {
		got, ok := NormalizeISBN(in)
		if got != want || ok != (want != "") {
			t.Errorf("NormalizeISBN(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
}

func TestFindYear(t *testing.T) {
	for in, want := range map[string]int{
		"2008": 2008, "2008-03-01": 2008, "March 2008": 2008, "Mar 1, 2008": 2008, "c1999.": 1999, "[1999?]": 1999,
		"": 0, "n.d.": 0, "19": 0, "18??": 0, "20080301": 0, "9999": 0, "0000": 0,
	} {
		got := 0
		if y := findYear(in); y != nil {
			got = *y
		}
		if got != want {
			t.Errorf("findYear(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestLanguageTag(t *testing.T) {
	for in, want := range map[string]string{
		"ind": "id", "eng": "en", "/languages/jav": "jv", "ger": "de", "fre": "fr", "may": "ms", "chi": "zh", "dut": "nl",
		"id": "id", "pt-BR": "pt-BR", "zh_TW": "zh-TW", "sun": "su", "ban": "ban",
		"": "", "und": "", "mul": "", "zxx": "", "english language": "", "x-private": "",
		"map": "", "bih": "", "sla": "", "nah": "", "qaa": "", "ace": "ace", "min": "min",
	} {
		if got := value(languageTag(in)); got != want {
			t.Errorf("languageTag(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestGoogleCover(t *testing.T) {
	for in, want := range map[string]string{
		"http://books.google.com/a?id=1&edge=curl": "https://books.google.com/a?id=1",
		"https://books.google.com.evil.example/a":  "",
		"https://x@books.google.com/a":             "",
		"https://books.google.com:8443/a":          "",
		"javascript://books.google.com/a":          "",
		"//books.google.com/a":                     "",
		"%":                                        "",
		"":                                         "",
		"https://books.google.com/" + strings.Repeat("a", 1900):   "https://books.google.com/" + strings.Repeat("a", 1900),
		"https://books.google.com/" + strings.Repeat("a", 2000):   "",
		"https://books.google.com/?q=" + strings.Repeat("(", 700): "", // longer when escaped
	} {
		if got := value(googleCover(in)); got != want {
			t.Errorf("googleCover(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPublisherName(t *testing.T) {
	for in, want := range map[string]string{
		"s.n.": "", "[S.n.]": "", "s. n.": "", "Sine nomine": "", "[publisher not identified]": "", "": "",
		"SN": "SN", "Эксмо": "Эксмо", "Gramedia": "Gramedia", "S.N. Books": "S.N. Books",
	} {
		if got := publisherName(in); got != want {
			t.Errorf("publisherName(%q) = %q, want %q", in, got, want)
		}
	}
	if got := publisherName("[s.n.]", "Balai Pustaka"); got != "Balai Pustaka" {
		t.Errorf("second name not used: %q", got)
	}
}

func TestLenientTypes(t *testing.T) {
	var v struct {
		A, B, C, D, E text
		F, G, H       textList
	}
	err := json.Unmarshal([]byte(`{"A":"s","B":{"type":"/type/text","value":"o"},"C":12,"D":null,"E":["x"],
		"F":["a",null,{"value":"b"},3],"G":"one","H":{"x":1}}`), &v)
	if err != nil {
		t.Fatal(err)
	}
	if v.A != "s" || v.B != "o" || v.C != "12" || v.D != "" || v.E != "" ||
		!reflect.DeepEqual(v.F, textList{"a", "b", "3"}) || !reflect.DeepEqual(v.G, textList{"one"}) || v.H != nil {
		t.Errorf("got %+v", v)
	}
}

func TestClean(t *testing.T) {
	if got := cleanLine(" a\x00\n\u200b b\xff ", 10); got != "a b" {
		t.Errorf("cleanLine: %q", got)
	}
	if got := cleanDescription(strings.Repeat("é", maxDescription+5)); utf8.RuneCountInString(got) != maxDescription {
		t.Errorf("description has %d characters", utf8.RuneCountInString(got))
	}
	if got := cleanDescription("if a <b and c> d"); got != "if a <b and c> d" {
		t.Errorf("not a tag: %q", got)
	}
	names := append([]string{" A ", "a", ""}, strings.Split(strings.Repeat("x", 30), "")...)
	for i := range names[3:] {
		names[3+i] += strings.Repeat("y", i)
	}
	if got := cleanNames(names); len(got) != maxAuthors || got[0] != "A" || got[1] != "x" {
		t.Errorf("cleanNames: %q", got)
	}
}

// Whatever a provider sends, the user can save it.
func TestCleanLineCanBeSaved(t *testing.T) {
	const malayalam = "\u0d05\u0d35\u0d28\u0d4d\u200d"
	for in, want := range map[string]string{
		"Laskar\u3164Pelangi":               "Laskar Pelangi",
		"Las\u034fkar\u2800Pelangi\u115f":   "Laskar Pelangi",
		"\u202aLaskar\u2028Pelangi\u202c":   "Laskar Pelangi",
		"\ufeffLaskar Pelangi\u200d":        "Laskar Pelangi",
		malayalam:                           malayalam,
		"\u200d":                            "",
		"\u0301":                            "",
		"\u3164\u2800":                      "",
		strings.Repeat("\u0958", 20):        strings.Repeat("\u0915\u093c", 10), // longer in NFC
		strings.Repeat("a", 19) + "\u200db": strings.Repeat("a", 19),
	} {
		got := cleanLine(in, 20)
		if got != want {
			t.Errorf("%+q: %+q, want %+q", in, got, want)
		}
		if saved := got; got != "" && (textline.Clean(&saved, 1, 20) != "" || saved != got) {
			t.Errorf("%+q: %+q cannot be saved as it is", in, got)
		}
	}
}
