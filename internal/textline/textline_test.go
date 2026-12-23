package textline

import (
	"strings"
	"testing"
)

func TestClean(t *testing.T) {
	const (
		empty     = "tidak boleh kosong"
		long      = "maksimal 10 karakter"
		control   = "tidak boleh berisi baris baru atau karakter kontrol"
		direction = "tidak boleh berisi karakter pengatur arah teks"
		invisible = "tidak boleh hanya berisi karakter yang tidak terlihat"
		fillers   = "tidak boleh berisi karakter kosong"
	)
	family, wales := "👨\u200d👩\u200d👧", "🏴\U000e0067\U000e0062\U000e0077\U000e006c\U000e0073\U000e007f"
	for _, tt := range []struct{ in, want, problem string }{
		{" \t Budi S.\u00a0\u3000\n", "Budi S.", ""},
		{"\u2028Budi\u2029", "Budi", ""}, // white space at the ends
		{"Cafe\u0301", "Caf\u00e9", ""},
		{strings.Repeat("e\u0301", 10), strings.Repeat("\u00e9", 10), ""}, // counted after NFC
		{strings.Repeat("x", 11), "", long},
		{"", "", empty},
		{" \u2003 ", "", empty},

		// Zero-width characters inside, and other scripts.
		{family, family, ""},
		{wales, wales, ""},
		{"\u2764\ufe0f", "\u2764\ufe0f", ""}, // red heart
		{"می\u200cخواهم", "می\u200cخواهم", ""},
		{"क\u094d\u200dष", "क\u094d\u200dष", ""},
		{"ab\u200bcd", "ab\u200bcd", ""},
		{"שלום", "שלום", ""},
		{"한글", "한글", ""},
		{"C++", "C++", ""},
		{"?", "?", ""},

		{"a\nb", "", control},
		{"a\x00b", "", control},
		{"a\u0085b", "", control},
		{"a\u2028b", "", control},
		{"a\u2029b", "", control},
		{"a\u202eb", "", direction},
		{"\u202aab\u202c", "", direction},
		{"\u2066ab\u2069", "", direction},

		{"\u0301", "", invisible},
		{"\u200d \u0301", "", invisible},
		{"Bu\u3164di", "", fillers},
		{"Bu\u115fdi", "", fillers},
		{"Bu\u2800di", "", fillers},
		{"Bu\u034fdi", "", fillers},

		// Blank characters at the ends are removed.
		{"\u3164", "", empty},
		{"\u2800 \u2800", "", empty},
		{"\u200b\u2060", "", empty},
		{"\u200bBudi \u200b", "Budi", ""},
		{"Budi\u200d", "Budi", ""},
		{"Budi\u3164", "Budi", ""},
		{"\ufeffBudi\u00ad", "Budi", ""},
		{"\u200eBudi\u200f", "Budi", ""},
		{"\u200d\u0d05", "\u0d05", ""},
		// Except a joiner after a virama.
		{"\u0d05\u0d35\u0d28\u0d4d\u200d", "\u0d05\u0d35\u0d28\u0d4d\u200d", ""}, // Malayalam
		{"\u0d05\u0d35\u0d28\u0d4d\u200d\u200b \ufeff", "\u0d05\u0d35\u0d28\u0d4d\u200d", ""},
		{"\u0915\u094d\u200c", "\u0915\u094d\u200c", ""}, // Hindi
		{"\u0d28\u0d4d \u200d", "\u0d28\u0d4d", ""},
	} {
		got := tt.in
		problem := Clean(&got, 1, 10)
		again := got
		if Clean(&again, 1, 10); again != got {
			t.Errorf("%+q: changed again from %+q to %+q", tt.in, got, again)
		}
		if problem != tt.problem || (problem == "" && got != tt.want) {
			t.Errorf("%+q: got %+q, %q; want %+q, %q", tt.in, got, problem, tt.want, tt.problem)
		}
	}
}

func TestEmptyMayBeAllowed(t *testing.T) {
	for in, want := range map[string]bool{"": true, "  ": true, "\u3164": true, "\u200b": true, "\u0301": false} {
		if problem := Clean(&in, 0, 10); (problem == "") != want {
			t.Errorf("%+q: %q", in, problem)
		}
	}
}

func TestRepair(t *testing.T) {
	for in, want := range map[string]string{
		"Judul\u3164Buku\u2800\u115f":    "Judul Buku",
		"a\nb\u2028c\x00d":               "a b c d",
		"\u202aab\u034fc\u202e\u2069":    "abc",
		"\u0d28\u0d4d\u200d \u200bbiasa": "\u0d28\u0d4d\u200d \u200bbiasa",
	} {
		got := Repair(in)
		if problem := Clean(&got, 1, 20); problem != "" || got != want {
			t.Errorf("%+q: %+q, %q; want %+q", in, got, problem, want)
		}
	}
}
