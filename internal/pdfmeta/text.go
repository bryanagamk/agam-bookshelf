package pdfmeta

import (
	"bytes"
	"encoding/binary"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Limits of BookUpdate in api/components/schemas/books.yaml.
const (
	maxTitle    = 500
	maxSubject  = 10_000
	maxAuthors  = 20
	maxAuthor   = 200
	maxKeywords = 30
	maxKeyword  = 50
)

// FallbackTitle is used when not even the file name has a usable title.
const FallbackTitle = "Tanpa judul"

// decodeText decodes a PDF text string: UTF-16 or UTF-8 with a byte order mark,
// otherwise PDFDocEncoding. Many programs write UTF-8 without the mark;
// non-ASCII text that is valid UTF-8 is hardly ever meant as anything else.
func decodeText(b []byte) string {
	switch {
	case bytes.HasPrefix(b, []byte("\xfe\xff")):
		return decodeUTF16(b[2:], binary.BigEndian)
	case bytes.HasPrefix(b, []byte("\xff\xfe")):
		return decodeUTF16(b[2:], binary.LittleEndian)
	case bytes.HasPrefix(b, []byte("\xef\xbb\xbf")):
		return strings.ToValidUTF8(string(b[3:]), "\ufffd")
	case utf8.Valid(b) && bytes.ContainsFunc(b, func(r rune) bool { return r >= 0x80 }):
		return string(b)
	}
	var s strings.Builder
	for _, c := range b {
		if r, ok := pdfDocEncoding[c]; ok {
			s.WriteRune(r)
		} else {
			s.WriteRune(rune(c)) // as in Latin-1
		}
	}
	return s.String()
}

func decodeUTF16(b []byte, order binary.ByteOrder) string {
	units := make([]uint16, 0, len(b)/2)
	for ; len(b) >= 2; b = b[2:] {
		u := order.Uint16(b)
		if u == 0x1b { // a language code between two escape characters
			if end := indexEscape(b[2:], order); end >= 0 {
				b = b[2+end:]
				continue
			}
		}
		units = append(units, u)
	}
	return string(utf16.Decode(units))
}

// indexEscape finds the closing escape character after at most 5 characters.
func indexEscape(b []byte, order binary.ByteOrder) int {
	for i := 0; i+2 <= len(b) && i <= 10; i += 2 {
		if order.Uint16(b[i:]) == 0x1b {
			return i
		}
	}
	return -1
}

// pdfDocEncoding holds the characters that differ from Latin-1 (ISO 32000-1,
// annex D.2).
var pdfDocEncoding = map[byte]rune{
	0x18: '˘', 0x19: 'ˇ', 0x1a: 'ˆ', 0x1b: '˙', 0x1c: '˝', 0x1d: '˛', 0x1e: '˚', 0x1f: '˜',
	0x80: '•', 0x81: '†', 0x82: '‡', 0x83: '…', 0x84: '—', 0x85: '–', 0x86: 'ƒ', 0x87: '⁄',
	0x88: '‹', 0x89: '›', 0x8a: '−', 0x8b: '‰', 0x8c: '„', 0x8d: '“', 0x8e: '”', 0x8f: '‘',
	0x90: '’', 0x91: '‚', 0x92: '™', 0x93: 'ﬁ', 0x94: 'ﬂ', 0x95: 'Ł', 0x96: 'Œ', 0x97: 'Š',
	0x98: 'Ÿ', 0x99: 'Ž', 0x9a: 'ı', 0x9b: 'ł', 0x9c: 'œ', 0x9d: 'š', 0x9e: 'ž', 0x9f: utf8.RuneError,
	0xa0: '€', 0xad: utf8.RuneError,
}

// clean normalises to NFC, turns control characters and all kinds of space into
// single spaces, removes invisible characters and limits the length.
func clean(s string, maxRunes int) string {
	s = strings.ToValidUTF8(s, "\ufffd")
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\u200c' || r == '\u200d': // needed by some scripts
			return r
		case unicode.IsSpace(r) || unicode.IsControl(r):
			return ' '
		case unicode.In(r, unicode.Cf, unicode.Co):
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(norm.NFC.String(s)), " ")
	if utf8.RuneCountInString(s) > maxRunes {
		s = strings.TrimSpace(string([]rune(s)[:maxRunes]))
	}
	return s
}

func firstText(maxRunes int, candidates ...string) string {
	for _, s := range candidates {
		if s = clean(s, maxRunes); s != "" {
			return s
		}
	}
	return ""
}

// chooseTitle returns the first usable title: XMP (which PDF 2.0 prefers and
// pdf.js shows), Info dictionary, file name.
func chooseTitle(xmp, info, filename string) string {
	for _, s := range []string{xmp, info} {
		if s = clean(s, maxTitle); !junkTitle(s) {
			return s
		}
	}
	if s := titleFromFilename(filename); s != "" {
		return s
	}
	return FallbackTitle
}

var junkTitles = []*regexp.Regexp{
	// Names that programs give to new documents, with an optional number.
	regexp.MustCompile(`(?i)^[^\pL\pN]*(untitled|no title|tanpa judul|title|judul|unknown|unnamed|none|null|(new |untitled |scanned )?document|dokumen( baru)?|(powerpoint )?presentation|presentasi|layout|slide|scan(ned)?|page|halaman|cover|img|image|print|pdf|book|buku|sheet|doc)[\s_-]*\d*[^\pL\pN]*$`),
	// Print drivers: "Microsoft Word - thesis.docx".
	regexp.MustCompile(`(?i)^microsoft (office )?(word|excel|powerpoint|publisher|visio) - `),
	// Scanner apps: "CamScanner 01-12-2024 10.30".
	regexp.MustCompile(`(?i)^(camscanner|adobe scan|new doc)\b.*\d`),
	// File names, paths and addresses.
	regexp.MustCompile(`(?i)\.(docx?|docm|dotx?|rtf|odt|txt|pdf|ps|eps|dvi|tex|indd|indb|qxd|qxp|pmd|p65|pptx?|ppsx?|odp|xlsx?|csv|cdr|psd|html?|xml|epub|mobi|djvu|jpe?g|png|tiff?|bmp)$`),
	regexp.MustCompile(`(?i)^([a-z]:[\\/]|\\\\|(file|https?|about):)`),
	// Identifiers.
	regexp.MustCompile(`(?i)^\{?[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}\}?$`),
	regexp.MustCompile(`^[^\pL]{8,}$`),
}

// years is a title such as "1945-1950".
var years = regexp.MustCompile(`^(1\d|20)\d\d\s*\pP\s*(1\d|20)\d\d$`)

func junkTitle(s string) bool {
	if !strings.ContainsFunc(s, isAlnum) || strings.ContainsRune(s, utf8.RuneError) {
		return true
	}
	if years.MatchString(s) {
		return false
	}
	return slices.ContainsFunc(junkTitles, func(re *regexp.Regexp) bool { return re.MatchString(s) })
}

func isAlnum(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

var (
	pdfExt     = regexp.MustCompile(`(?i)(\s*\.pdf)+$`)
	copySuffix = regexp.MustCompile(`(?i)(\s*\(\d{1,2}\)|\s*-\s*(copy|salinan)|\s+copy)+$`)
	// A dot or hyphen, except in numbers such as 1.2 or 2019-2020.
	separator = regexp.MustCompile(`(\D)[.-]+|[.-]+(\D|$)`)
)

// titleFromFilename turns "clean_architecture-2nd.pdf" into "clean architecture
// 2nd". Hyphens and dots separate words only if nothing else does.
func titleFromFilename(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	name = path.Base(name)
	if s, err := url.PathUnescape(name); err == nil && strings.Contains(name, "%20") {
		name = path.Base(s)
	}
	name = pdfExt.ReplaceAllString(clean(name, 10*maxTitle), "")
	name = copySuffix.ReplaceAllString(name, "")
	name = strings.TrimSpace(strings.ReplaceAll(name, "_", " "))
	if !strings.Contains(name, " ") {
		name = separator.ReplaceAllString(name, "$1 $2")
	}
	name = clean(name, maxTitle)
	if !strings.ContainsFunc(name, isAlnum) {
		return ""
	}
	return name
}

// junkAuthors are account names that programs fill in.
var junkAuthors = regexp.MustCompile(`(?i)^[^\pL\pN]*(user|(windows|microsoft( office)?) user|pengguna|admin(istrator)?|owner|author|penulis|unknown|anonymous|none|null|pc|asus|acer|lenovo|hp|dell|toshiba)?[^\pL\pN]*\d*$`)

var (
	conjunction = regexp.MustCompile(`(?i)^\s*(dan|and|&)\s+`)
	// Initials and degrees: "J.R.R.", "S. Kom.", "M.Hum", "Ph.D.", "MBA".
	suffix = regexp.MustCompile(`(?i)^\s*((\pL{1,5}\.\s*)+(\pL|kom|hum|pd|pdi|si|ag|sc|eng|psi|farm|ked|kep|sos|ak|kes|kn|ds|sn|ikom|stat|litt)?|jr|sr|ii|iii|iv|phd|mba|msc|bsc|md)\s*$`)
)

// splitAuthors splits a list of names at semicolons. Without any, it splits at
// commas if that is safe, since commas also occur in names: "Tolkien, J.R.R.",
// "Budi Santoso, S. Kom.". That is, if each name has two or more words, or if
// the last one starts with "and". "García Márquez, Gabriel José" is thus taken
// for two authors: it looks just like "Budi Santoso, Siti Aminah", which is
// more common.
func splitAuthors(s string) []string {
	var names []string
	safe := true
	if strings.Contains(s, ";") {
		names = strings.Split(s, ";")
	} else {
		for _, part := range strings.Split(s, ",") {
			switch {
			case strings.TrimSpace(part) == "":
			case len(names) > 0 && suffix.MatchString(part):
				names[len(names)-1] += "," + part
			default:
				safe = safe && len(strings.Fields(part)) >= 2
				names = append(names, part)
			}
		}
	}
	if len(names) < 2 {
		return []string{s}
	}
	last := &names[len(names)-1]
	if name := conjunction.ReplaceAllString(*last, ""); name != *last {
		*last, safe = name, true
	} else if strings.Contains(s, ";") {
		safe = true
	}
	if !safe {
		return []string{s}
	}
	return names
}

func splitKeywords(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ';' || r == '\n' || r == '\r' })
}

// chooseAuthors prefers XMP, which has them as a list.
func chooseAuthors(xmp, info []string) []string {
	for _, list := range [][]string{xmp, info} {
		if names := cleanList(list, maxAuthors, maxAuthor, junkAuthors); len(names) > 0 {
			return names
		}
	}
	return nil
}

func chooseKeywords(xmp, info []string) []string {
	if list := cleanList(xmp, maxKeywords, maxKeyword, nil); len(list) > 0 {
		return list
	}
	return cleanList(info, maxKeywords, maxKeyword, nil)
}

// cleanList cleans the items and drops empty, repeated and junk ones.
func cleanList(items []string, maxItems, maxRunes int, junk *regexp.Regexp) []string {
	var list []string
	seen := map[string]bool{}
	for _, s := range items {
		s = clean(s, maxRunes)
		key := strings.ToLower(s)
		if s == "" || seen[key] || strings.ContainsRune(s, utf8.RuneError) || junk != nil && junk.MatchString(s) {
			continue
		}
		seen[key] = true
		if list = append(list, s); len(list) == maxItems {
			break
		}
	}
	return list
}
