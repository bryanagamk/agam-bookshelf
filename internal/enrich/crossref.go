package enrich

import (
	"context"
	"errors"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const (
	crossrefTimeout = 5 * time.Second
	maxDOI          = 200 // bytes
	maxDOIs         = 3   // to ask for

	// The title and first author of a paper are near the top of its first page;
	// those of cited works usually are not. Counted in letters and digits.
	paperHead = 2500
	// minLoneTitle is for works without authors, whose title may be "Editorial".
	minLoneTitle = 20
)

// doiPattern also accepts "_" for the slash, which file names cannot have.
var doiPattern = regexp.MustCompile(`(?:^|[^\d.])(10\.\d{4,9}[/_][^\s"<>\\^{}|` + "`" + `]+)`)

// findDOIs returns the DOIs in s in lower case, which makes no difference.
func findDOIs(s string) []string {
	var found []string
	for _, m := range doiPattern.FindAllStringSubmatch(s, -1) {
		doi := strings.ToLower(m[1])
		if i := strings.IndexAny(doi, "/_"); doi[i] == '_' {
			doi = doi[:i] + "/" + doi[i+1:]
		}
		// Punctuation at the end belongs to the text around it, and so does a
		// bracket that is not opened in the DOI.
		for {
			last, size := utf8.DecodeLastRuneInString(doi)
			unopened := last == ')' && strings.Count(doi, ")") > strings.Count(doi, "(") ||
				last == ']' && strings.Count(doi, "]") > strings.Count(doi, "[")
			if !unopened && !strings.ContainsRune(".,;:'’”/_-", last) {
				break
			}
			doi = doi[:len(doi)-size]
		}
		if _, suffix, ok := strings.Cut(doi, "/"); ok && suffix != "" && len(doi) <= maxDOI && !slices.Contains(found, doi) {
			found = append(found, doi)
		}
	}
	return found
}

// MatchPaper looks for the paper (or other work with a DOI) that a file contains.
// about are the texts about the file, such as its name: a DOI in there is that of
// the file. firstPage is the text of its first page, where a DOI may also be that
// of a cited work, so the page must begin with the title and author that belong to
// it. The result is nil if there is no such DOI, or Crossref does not know it.
func (c *Client) MatchPaper(ctx context.Context, about []string, firstPage string) (match *Candidate, warnings []error) {
	dois := findDOIs(strings.Join(about, "\n"))
	certain := min(len(dois), maxDOIs)
	for _, doi := range findDOIs(firstPage) {
		if !slices.Contains(dois, doi) {
			dois = append(dois, doi)
		}
	}
	dois = dois[:min(len(dois), maxDOIs)]
	if len(dois) == 0 {
		return nil, nil
	}

	ctx, cancel := context.WithTimeout(ctx, orDefault(c.crossref, crossrefTimeout))
	defer cancel()
	found := make([]*Candidate, len(dois))
	warnings = each(len(dois), func(i int) (err error) {
		found[i], err = c.queryCrossref(ctx, dois[i])
		if err != nil {
			err = fmt.Errorf("%s: %w", Crossref, err)
		}
		return err
	})
	head := letters(firstPage)
	head = head[:min(len(head), paperHead)]
	longest := 0
	for i, f := range found {
		if f == nil {
			continue
		}
		if i < certain {
			return f, warnings
		}
		// "Comment on X" also contains the title X.
		if n := len(letters(value(f.Title))); n > longest && f.isOn(string(head)) {
			match, longest = f, n
		}
	}
	return match, warnings
}

// isOn reports whether the page has the title and first author of c.
func (c *Candidate) isOn(page string) bool {
	title := letters(value(c.Title))
	if len(title) == 0 || !strings.Contains(page, string(title)) {
		return false
	}
	if c.familyName == "" {
		return len(title) >= minLoneTitle
	}
	return strings.Contains(page, string(letters(c.familyName)))
}

// letters returns the letters and digits of s in lower case and without accents.
// Lines, hyphens and ligatures differ between a page and what is known about it.
func letters(s string) []rune {
	var kept []rune
	for _, r := range norm.NFKD.String(s) {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			kept = append(kept, unicode.ToLower(r))
		}
	}
	return kept
}

// queryCrossref returns nil if Crossref does not know the DOI, or no title for it.
func (c *Client) queryCrossref(ctx context.Context, doi string) (*Candidate, error) {
	var resp struct {
		Message *struct {
			DOI       text     `json:"DOI"`
			Type      text     `json:"type"`
			Title     textList `json:"title"`
			Subtitle  textList `json:"subtitle"`
			Container textList `json:"container-title"`
			Publisher text     `json:"publisher"`
			Abstract  text     `json:"abstract"`
			Language  text     `json:"language"`
			ISBN      textList `json:"ISBN"`
			Authors   list[lenient[struct {
				Given  text `json:"given"`
				Family text `json:"family"`
				Name   text `json:"name"` // of an organization
			}]] `json:"author"`
			Issued lenient[struct {
				Parts list[textList] `json:"date-parts"`
			}] `json:"issued"`
		} `json:"message"`
	}
	base := orDefault(c.CrossrefURL, "https://api.crossref.org")
	err := c.getJSON(ctx, base, "/works/"+url.PathEscape(doi), nil, nil, &resp)
	if errors.Is(err, statusError(http.StatusNotFound)) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	m := resp.Message
	if m == nil {
		return nil, errors.New("unexpected response: no message")
	}
	title := cleanLine(plainMarkup(m.Title.first()), maxTitle)
	if title == "" {
		return nil, nil
	}
	f := &Candidate{
		Source:      Crossref,
		SourceID:    orDefault(string(m.DOI), doi),
		Title:       &title,
		Description: optional(cleanAbstract(string(m.Abstract))),
		Publisher:   optional(publisherName(html.UnescapeString(string(m.Publisher)))),
		Language:    languageTag(string(m.Language)),
		Tags:        []string{},
		subtitle:    cleanLine(plainMarkup(m.Subtitle.first()), maxTitle),
	}
	var names []string
	for _, a := range m.Authors {
		name := strings.TrimSpace(string(a.v.Given) + " " + string(a.v.Family))
		if name == "" {
			name = string(a.v.Name)
		}
		names = append(names, html.UnescapeString(name))
	}
	f.Authors = cleanNames(names)
	if len(m.Authors) > 0 {
		f.familyName = html.UnescapeString(orDefault(string(m.Authors[0].v.Family), string(m.Authors[0].v.Name)))
	}
	if parts := m.Issued.v.Parts; len(parts) > 0 {
		f.PublishedYear = findYear(parts[0].first())
	}
	switch m.Type {
	case "journal-article":
		// There is no field for the journal.
		if journal := cleanLine(plainMarkup(m.Container.first()), maxName); utf8.RuneCountInString(journal) <= maxJournal {
			f.Tags = append(f.Tags, journal)
		}
		f.Tags = slices.DeleteFunc(f.Tags, func(t string) bool { return t == "" })
	case "book", "monograph", "edited-book", "reference-book", "proceedings":
		// The ISBN of a chapter or a paper is that of the whole book.
		if isbns := normalizeISBNs(m.ISBN); len(isbns) > 0 {
			f.ISBN = &isbns[0]
		}
	}
	return f, nil
}

const maxJournal = 100

var (
	jatsBreak = regexp.MustCompile(`(?i)</jats:(p|title|sec|list-item)>`)
	xmlTag    = regexp.MustCompile(`(?i)</?(jats|mml):[^<>]*>`)
	// abstractTitle is a heading that says nothing in a description.
	abstractTitle = regexp.MustCompile(`(?i)^\s*(<jats:sec>\s*)?<jats:title>\s*(abstract|summary)\s*</jats:title>`)
)

// plainMarkup removes the tags of a title, such as <i>.
func plainMarkup(s string) string { return cleanDescription(xmlTag.ReplaceAllString(s, "")) }

func cleanAbstract(s string) string {
	s = abstractTitle.ReplaceAllString(s, "")
	return plainMarkup(jatsBreak.ReplaceAllString(s, "\n"))
}
