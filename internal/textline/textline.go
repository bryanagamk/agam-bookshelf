// Package textline holds the rules for names and titles that users type: one
// line of text that looks like what it is. Books, shelves and users share them.
package textline

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Clean trims s and returns what is wrong with it, or "". The limits are in
// characters. Accents are stored in one form (NFC), so that names that look equal
// are equal.
//
// Zero-width characters are refused only at the ends, where nobody sees them. In
// between they have a use: they join emoji and separate letters or words in
// Persian, Hindi or Thai.
func Clean(s *string, minimum, maximum int) (problem string) {
	*s = strings.TrimSpace(norm.NFC.String(*s))
	n := utf8.RuneCountInString(*s)
	first, _ := utf8.DecodeRuneInString(*s)
	last, _ := utf8.DecodeLastRuneInString(*s)
	switch {
	case n < minimum:
		return "tidak boleh kosong"
	case n > maximum:
		return fmt.Sprintf("maksimal %d karakter", maximum)
	case n == 0:
		return ""
	case strings.ContainsFunc(*s, breaksLine):
		return "tidak boleh berisi baris baru atau karakter kontrol"
	case strings.ContainsFunc(*s, changesDirection):
		return "tidak boleh berisi karakter pengatur arah teks"
	case !strings.ContainsFunc(*s, visible):
		return "tidak boleh hanya berisi karakter yang tidak terlihat"
	case blank(first) || blank(last):
		return "tidak boleh diawali atau diakhiri karakter yang tidak terlihat"
	}
	return ""
}

func breaksLine(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }

// changesDirection reports the embeddings, overrides and isolates. They can make
// a text look like another one, and also turn around what is shown after it.
func changesDirection(r rune) bool {
	return r >= '\u202a' && r <= '\u202e' || r >= '\u2066' && r <= '\u2069'
}

// visible reports whether r shows something on its own, unlike a zero-width space
// or a combining mark.
func visible(r rune) bool {
	return unicode.In(r, unicode.L, unicode.N, unicode.P, unicode.S) && !blank(r)
}

// blank reports the characters, other than spaces, that show nothing. Not all of
// unicode.Cf: flags such as the one of Wales end with an invisible tag, and some
// Arabic signs in it are visible.
func blank(r rune) bool {
	switch r {
	case '\u115f', '\u1160', '\u3164', '\uffa0', // Hangul fillers
		'\u2800',           // blank Braille
		'\u00ad', '\u034f', // soft hyphen, grapheme joiner
		'\u061c', '\u200e', '\u200f', // direction marks
		'\u180e', '\u200b', '\u200c', '\u200d', '\ufeff':
		return true
	}
	return r >= '\u2060' && r <= '\u206f' // word joiner, invisible operators
}
