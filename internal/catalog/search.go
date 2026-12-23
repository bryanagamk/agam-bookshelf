package catalog

import (
	"strings"
	"unicode"
)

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
			terms = append(terms, `"`+strings.ReplaceAll(w, `"`, `""`)+`"*`)
		}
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
