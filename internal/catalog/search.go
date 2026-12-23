package catalog

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// maxTerms is how many words of a search are used. Every word costs a pass over
// all books that contain it, so a search for 26 letters would keep the server
// busy for a long time. Words are dropped shortest first: these cost the most and
// say the least about the book.
const maxTerms = 8

// matchQuery turns the text typed by a user into an FTS5 query in which every
// word must occur as the beginning of a word. It returns "" if there is nothing
// to search for, because s is blank or has only punctuation.
//
// Each word becomes a quoted string, in which FTS5 has no operators. A word with
// punctuation inside, such as "e-book", matches its parts in sequence.
func matchQuery(s string) string {
	words := strings.FieldsFunc(strings.ToValidUTF8(s, " "), func(r rune) bool {
		// FTS5 reads its query up to the first NUL.
		return unicode.IsSpace(r) || unicode.IsControl(r)
	})
	var terms []string
	for i, w := range words {
		if hasToken(w) && !implied(w, i, words) {
			terms = append(terms, w)
		}
	}
	if len(terms) > maxTerms {
		slices.SortStableFunc(terms, func(a, b string) int { return utf8.RuneCountInString(b) - utf8.RuneCountInString(a) })
		terms = terms[:maxTerms]
	}
	for i, w := range terms {
		terms[i] = `"` + strings.ReplaceAll(w, `"`, `""`) + `"*`
	}
	return strings.Join(terms, " ")
}

// hasToken reports whether the unicode61 tokenizer finds a word in s.
func hasToken(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool {
		return unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.Is(unicode.Co, r)
	})
}

// implied reports whether another word makes words[i] redundant: everything that
// matches "arsitek" also matches "ars". Short words are the expensive ones.
func implied(w string, i int, words []string) bool {
	w = strings.ToLower(w)
	for j, other := range words {
		other = strings.ToLower(other)
		if j != i && strings.HasPrefix(other, w) && (len(other) > len(w) || j < i) {
			return true
		}
	}
	return false
}
