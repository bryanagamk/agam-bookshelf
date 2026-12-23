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
		ends      = "tidak boleh diawali atau diakhiri karakter yang tidak terlihat"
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

		{"\u3164", "", invisible},
		{"\u2800 \u2800", "", invisible},
		{"\u115f\u1160", "", invisible},
		{"\u200b\u2060", "", invisible},
		{"\u200d \u0301", "", invisible},

		{"\u200bBudi", "", ends},
		{"Budi\u200d", "", ends},
		{"Budi \u200b", "", ends},
		{"Budi\u3164", "", ends},
		{"\ufeffBudi", "", ends},
		{"Budi\u200f", "", ends},
	} {
		got := tt.in
		problem := Clean(&got, 1, 10)
		if problem != tt.problem || (problem == "" && got != tt.want) {
			t.Errorf("%+q: got %+q, %q; want %+q, %q", tt.in, got, problem, tt.want, tt.problem)
		}
	}
}

func TestEmptyMayBeAllowed(t *testing.T) {
	for in, want := range map[string]bool{"": true, "  ": true, "\u3164": false, "\u200b": false} {
		if problem := Clean(&in, 0, 10); (problem == "") != want {
			t.Errorf("%+q: %q", in, problem)
		}
	}
}
