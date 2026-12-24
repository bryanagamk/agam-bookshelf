package enrich

import (
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Match looks for the one book that q describes, to use its data without asking
// anybody. A result that only looks similar is worse than none, so it returns nil
// unless the ISBN is the same, or the title and author say the same. If the book
// is not found by its ISBN, it is searched for by title.
//
// The providers are asked in the order of Search, but here results that do not
// match count as nothing found. warnings and err are as in Search.
func (c *Client) Match(ctx context.Context, q Query) (match *Candidate, warnings []error, err error) {
	s, ok := newSearch(q)
	if !ok {
		return nil, nil, ErrNoQuery
	}
	if s.isbn != "" {
		res, err := c.run(ctx, s, func(found []Candidate) []Candidate {
			return slices.DeleteFunc(found, func(c Candidate) bool { return value(c.ISBN) != s.isbn })
		})
		if err != nil || len(res.Candidates) > 0 {
			return mostComplete(res.Candidates), res.Warnings, err
		}
		warnings = res.Warnings
		s.isbn = ""
		if searchWords(s.title) == "" || titleISBN(s.title) != "" {
			return nil, warnings, nil
		}
	}
	res, err := c.run(ctx, s, s.matching)
	return mostComplete(res.Candidates), append(warnings, res.Warnings...), err
}

// mostComplete returns the first of the candidates that know the most.
func mostComplete(list []Candidate) *Candidate {
	var best *Candidate
	most := -1
	for i := range list {
		c := &list[i]
		known := 0
		for _, ok := range []bool{
			len(c.Authors) > 0, c.Description != nil, c.ISBN != nil, c.Publisher != nil,
			c.PublishedYear != nil, c.Language != nil, len(c.Tags) > 0,
		} {
			if ok {
				known++
			}
		}
		if known > most {
			best, most = c, known
		}
	}
	return best
}

// matching returns the candidates that are the book s asks for.
func (s search) matching(found []Candidate) []Candidate {
	found = slices.DeleteFunc(found, func(c Candidate) bool { return !s.matches(c) })
	if len(plainWords(s.author)) > 0 || len(found) == 0 {
		return found
	}
	// Without author, a title that several people used says too little.
	first := strings.Join(plainWords(strings.Join(found[0].Authors, " ")), " ")
	for _, c := range found {
		if strings.Join(plainWords(strings.Join(c.Authors, " ")), " ") != first {
			return nil
		}
	}
	return found
}

func (s search) matches(c Candidate) bool {
	asked, title := plainWords(s.title), plainWords(value(c.Title))
	full := append(slices.Clone(title), plainWords(c.subtitle)...)
	year := ""
	if c.PublishedYear != nil {
		year = strconv.Itoa(*c.PublishedYear)
	}
	if len(asked) == 0 || len(title) == 0 {
		return false
	}
	// Volume 1 is not volume 2.
	isNumber := func(w string) bool { return !strings.ContainsFunc(w, func(r rune) bool { return !unicode.IsDigit(r) }) }
	for _, w := range asked {
		if isNumber(w) && w != year && !slices.Contains(full, w) {
			return false
		}
	}
	for _, w := range full {
		if isNumber(w) && !slices.Contains(asked, w) {
			return false
		}
	}

	// The names of files often contain author, publisher and year too.
	about := slices.Concat(full, plainWords(strings.Join(c.Authors, " ")), plainWords(value(c.Publisher)), []string{year})
	same := containsAll(about, asked) && containsAll(asked, title)
	if len(plainWords(s.author)) == 0 {
		return same && len(asked) > 1
	}
	if !slices.ContainsFunc(c.Authors, func(name string) bool { return sameName(name, s.author) }) {
		return false
	}
	return same || slices.Equal(plainWords(mainTitle(s.title, s.author)), plainWords(mainTitle(value(c.Title), s.author)))
}

// sameName reports whether one name has all words of the other, in any order and
// apart from initials: "Martin, Robert C." is "Robert Martin".
func sameName(a, b string) bool {
	long := func(s string) []string {
		return slices.DeleteFunc(plainWords(s), func(w string) bool { return utf8.RuneCountInString(w) < 2 })
	}
	x, y := long(a), long(b)
	return len(x) > 0 && len(y) > 0 && (containsAll(x, y) || containsAll(y, x))
}

func containsAll(list, words []string) bool {
	return !slices.ContainsFunc(words, func(w string) bool { return !slices.Contains(list, w) })
}

// plainWords returns the words of s in lower case and without accents.
func plainWords(s string) []string {
	s = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Mn, r) || r == '\'' || r == '’' {
			return -1
		}
		return unicode.ToLower(r)
	}, norm.NFKD.String(s))
	return strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
}

var (
	isbn13 = regexp.MustCompile(`(?:^|\D)(97[89](?:[\s\p{Pd}]?\d){10})(?:\D|$)`)
	// Ten digits alone may be anything.
	// Springer names the file of a chapter after the book: 978-3-030-33687-5_12.pdf.
	chapter = regexp.MustCompile(`^_\d{1,3}(?:\D|$)`)
	isbn10  = regexp.MustCompile(`(?i)isbn(?:\p{Pd}?10)?[\s:_]*(\d(?:[\s\p{Pd}]?\d){8}[\s\p{Pd}]?[\dx])(?:[^\dx]|$)`)
)

// FindISBN returns the first ISBN in the texts, such as a file name, with 13
// digits, or "".
func FindISBN(texts ...string) string {
	for _, pattern := range []*regexp.Regexp{isbn13, isbn10} {
		for _, s := range texts {
			for m := pattern.FindStringSubmatchIndex(s); m != nil; m = pattern.FindStringSubmatchIndex(s) {
				if isbn, ok := NormalizeISBN(s[m[2]:m[3]]); ok && !chapter.MatchString(s[m[3]:]) {
					return isbn
				}
				s = s[m[3]:] // the character after it may begin the next one
			}
		}
	}
	return ""
}

// titleISBN returns the ISBN if the title is nothing else, as for files that are
// named after it.
func titleISBN(title string) string {
	isbn, ok := NormalizeISBN(title)
	if !ok {
		return ""
	}
	return isbn
}

// ---- Tags ----

const (
	maxTag      = 50
	maxTags     = 8 // of one candidate
	maxTagWords = 4
)

// uselessTag matches what the providers use for their own purposes, or what says
// nothing about a book.
var uselessTag = regexp.MustCompile(`(?i)^(general|other|books?|ebooks?|nonfiction|non-fiction|accessible book|protected daisy|in library|large type books|long now manual.*|open library.*|overdrive|internet archive.*|new york times.*|reading level.*|electronic books?|textbooks?)$`)

// cleanTags returns short names. Google has paths such as "Computers / Software
// Development / General"; Open Library has everything from "Fiction, general" to
// "nyt:trade-fiction=2011-01-01".
func cleanTags(list []string) []string {
	names := []string{}
	seen := map[string]bool{}
	for _, path := range list {
		for _, s := range strings.Split(path, " / ") {
			s = cleanLine(s, maxName)
			key := strings.ToLower(s)
			if s == "" || seen[key] || utf8.RuneCountInString(s) > maxTag || len(strings.Fields(s)) > maxTagWords ||
				strings.ContainsAny(s, ",:;=()[]/_") || strings.Contains(s, "--") || uselessTag.MatchString(s) ||
				!strings.ContainsFunc(s, unicode.IsLetter) {
				continue
			}
			seen[key] = true
			if names = append(names, s); len(names) == maxTags {
				return names
			}
		}
	}
	return names
}
