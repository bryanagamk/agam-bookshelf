package enrich

import (
	"encoding/json"
	"html"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/language"
)

// Limits of BookUpdate in api/components/schemas/books.yaml.
const (
	maxTitle       = 500
	maxDescription = 10_000
	maxName        = 200 // author, publisher
	maxAuthors     = 20
	maxYear        = 2100
)

// The providers are not strict about types: a description is a string or an
// object, a list may be a single value. The types below accept what they can use
// and ignore the rest, so that one odd field does not spoil a whole response.

// lenient is a T, or its zero value if the JSON does not fit.
type lenient[T any] struct{ v T }

func (l *lenient[T]) UnmarshalJSON(b []byte) error {
	var v T
	if json.Unmarshal(b, &v) == nil {
		l.v = v
	}
	return nil
}

// text is a string, a number, or an object {"value": string}.
type text string

func (t *text) UnmarshalJSON(b []byte) error {
	var v any
	_ = json.Unmarshal(b, &v)
	if m, ok := v.(map[string]any); ok {
		v = m["value"]
	}
	switch v := v.(type) {
	case string:
		*t = text(v)
	case float64:
		*t = text(strconv.FormatFloat(v, 'f', -1, 64))
	}
	return nil
}

// textList is a list of texts or a single one.
type textList []string

func (l *textList) UnmarshalJSON(b []byte) error {
	var items []text
	if json.Unmarshal(b, &items) != nil {
		var t text
		_ = json.Unmarshal(b, &t)
		items = []text{t}
	}
	*l = nil
	for _, t := range items {
		if t != "" {
			*l = append(*l, string(t))
		}
	}
	return nil
}

func (l textList) first() string {
	if len(l) == 0 {
		return ""
	}
	return l[0]
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// NormalizeISBN checks an ISBN-10 or ISBN-13, with or without hyphens and
// spaces, and returns it as 13 digits.
func NormalizeISBN(s string) (string, bool) {
	s = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.Is(unicode.Pd, r) {
			return -1
		}
		return r
	}, s)
	switch len(s) {
	case 10:
		sum := 0
		for i, c := range []byte(s) {
			d := int(c - '0')
			if i == 9 && (c == 'X' || c == 'x') {
				d = 10
			} else if c < '0' || c > '9' {
				return "", false
			}
			sum += (10 - i) * d
		}
		if sum%11 != 0 {
			return "", false
		}
		s = "978" + s[:9]
		return s + string(checkDigit13(s)), true
	case 13:
		for _, c := range []byte(s) {
			if c < '0' || c > '9' {
				return "", false
			}
		}
		if s[:3] != "978" && s[:3] != "979" || s[12] != checkDigit13(s) {
			return "", false
		}
		return s, true
	}
	return "", false
}

// checkDigit13 uses the first 12 digits of s.
func checkDigit13(s string) byte {
	sum := 0
	for i := range 12 {
		sum += int(s[i]-'0') * (1 + i%2*2)
	}
	return byte('0' + (10-sum%10)%10)
}

func normalizeISBNs(list []string) []string {
	var valid []string
	for _, s := range list {
		if isbn, ok := NormalizeISBN(s); ok {
			valid = append(valid, isbn)
		}
	}
	return valid
}

// cleanLine makes s a single line without control and invisible characters.
func cleanLine(s string, maxRunes int) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r) || unicode.IsControl(r):
			return ' '
		case unicode.Is(unicode.Cf, r) && r != '\u200c' && r != '\u200d': // which some scripts need
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
	return truncate(strings.Join(strings.Fields(s), " "), maxRunes)
}

func truncate(s string, maxRunes int) string {
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	return strings.TrimSpace(string([]rune(s)[:maxRunes]))
}

var (
	breakTag = regexp.MustCompile(`(?i)<(br|/p|/div|/li)\s*/?>`)
	otherTag = regexp.MustCompile(`(?i)</?(p|div|li|ul|ol|b|i|u|em|strong|span|a|font|h[1-6]|sup|sub)(\s[^<>]*=[^<>]*)?\s*/?>`)
	blank    = regexp.MustCompile(`\n{3,}`)
)

// cleanDescription returns plain text and keeps line breaks. Google uses simple
// HTML. The result is not safe to use as HTML.
func cleanDescription(s string) string {
	s = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(s)
	s = html.UnescapeString(otherTag.ReplaceAllString(breakTag.ReplaceAllString(s, "\n"), ""))
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		lines[i] = cleanLine(l, len(l))
	}
	s = blank.ReplaceAllString(strings.Join(lines, "\n"), "\n\n")
	return truncate(strings.TrimSpace(s), maxDescription)
}

func cleanNames(list []string) []string {
	names := []string{}
	seen := map[string]bool{}
	for _, s := range list {
		s = cleanLine(s, maxName)
		if key := strings.ToLower(s); s != "" && !seen[key] && len(names) < maxAuthors {
			seen[key] = true
			names = append(names, s)
		}
	}
	return names
}

var number = regexp.MustCompile(`\d+`)

// findYear finds the first number of four digits that can be a year in a date
// such as "2008", "2008-03", "March 2008" or "c1999".
func findYear(s string) *int {
	for _, n := range number.FindAllString(s, -1) {
		if year, err := strconv.Atoi(n); err == nil && len(n) == 4 && year >= 1000 && year <= maxYear {
			return &year
		}
	}
	return nil
}

// marcLanguages are the codes of Open Library (MARC 21) that differ from
// ISO 639-3, which package language knows.
var marcLanguages = map[string]string{
	"alb": "sq", "arm": "hy", "baq": "eu", "bur": "my", "chi": "zh", "cze": "cs", "dut": "nl",
	"fre": "fr", "geo": "ka", "ger": "de", "gre": "el", "ice": "is", "mac": "mk", "mao": "mi",
	"may": "ms", "per": "fa", "rum": "ro", "slo": "sk", "tib": "bo", "wel": "cy",
}

var tagPattern = regexp.MustCompile(`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$`)

// languageTag turns "ind", "/languages/ind", "id" or "pt-BR" into a BCP 47 tag.
func languageTag(s string) *string {
	s = strings.TrimPrefix(strings.TrimSpace(s), "/languages/")
	if iso, ok := marcLanguages[strings.ToLower(s)]; ok {
		s = iso
	}
	tag, err := language.Parse(s)
	if err != nil {
		return nil
	}
	switch base, _, _ := tag.Raw(); base.String() {
	case "und", "mul", "zxx", "mis":
		return nil
	}
	if s = tag.String(); !tagPattern.MatchString(s) {
		return nil
	}
	return &s
}
