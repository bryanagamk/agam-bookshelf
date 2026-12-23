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
// Zero-width characters are removed at the ends, where they often come along
// with a copied text. In between they have a use: they join emoji and separate
// letters or words in Persian, Hindi or Thai.
func Clean(s *string, minimum, maximum int) (problem string) {
	*s = trim(norm.NFC.String(*s))
	n := utf8.RuneCountInString(*s)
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
	case !strings.ContainsFunc(*s, Visible):
		return "tidak boleh hanya berisi karakter yang tidak terlihat"
	case strings.ContainsFunc(*s, filler):
		return "tidak boleh berisi karakter kosong"
	}
	return ""
}

// Repair replaces the characters that Clean refuses. It is for text that nobody
// can correct before it is stored, such as the title in a PDF.
func Repair(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case changesDirection(r) || r == '\u034f':
			return -1
		case breaksLine(r) || filler(r):
			return ' '
		}
		return r
	}, s)
}

// trim removes white space and blank characters at the ends, except a joiner that
// belongs to the last letter: in Malayalam or Sinhala, a letter with a virama
// looks different with it.
func trim(s string) string {
	remove := func(r rune) bool { return unicode.IsSpace(r) || Blank(r) && !changesDirection(r) }
	s = strings.TrimLeftFunc(s, remove)
	end := len(strings.TrimRightFunc(s, remove))
	last, _ := utf8.DecodeLastRuneInString(s[:end])
	if next, size := utf8.DecodeRuneInString(s[end:]); (next == '\u200c' || next == '\u200d') && virama(last) {
		end += size
	}
	return s[:end]
}

func virama(r rune) bool {
	const class = 9 // canonical combining class
	return norm.NFC.PropertiesString(string(r)).CCC() == class
}

func breaksLine(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }

// changesDirection reports the embeddings, overrides and isolates. They can make
// a text look like another one, and also turn around what is shown after it.
func changesDirection(r rune) bool {
	return r >= '\u202a' && r <= '\u202e' || r >= '\u2066' && r <= '\u2069'
}

// Visible reports whether r shows something on its own, unlike a zero-width space
// or a combining mark.
func Visible(r rune) bool {
	return unicode.In(r, unicode.L, unicode.N, unicode.P, unicode.S) && !Blank(r)
}

// Blank reports the characters, other than spaces, that show nothing. Not all of
// unicode.Cf: flags such as the one of Wales end with an invisible tag, and some
// Arabic signs in it are visible.
func Blank(r rune) bool {
	switch r {
	case '\u00ad', // soft hyphen
		'\u061c', '\u200e', '\u200f', // direction marks
		'\u180e', '\u200b', '\u200c', '\u200d', '\ufeff':
		return true
	}
	return filler(r) || r >= '\u2060' && r <= '\u206f' // word joiner, invisible operators
}

// filler reports the blank characters that names do not need anywhere.
func filler(r rune) bool {
	switch r {
	case '\u115f', '\u1160', '\u3164', '\uffa0', // Hangul fillers
		'\u2800', // blank Braille
		'\u034f': // grapheme joiner
		return true
	}
	return false
}
