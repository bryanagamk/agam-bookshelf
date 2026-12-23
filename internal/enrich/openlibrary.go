package enrich

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
)

// Search results have no descriptions; they are fetched for the best matches.
const maxDescriptions = 3

// A search result is a work. Its "editions" holds the edition that matches the
// query best. The publishers, languages and ISBNs of the work are those of all
// editions together, so they are not requested.
const openLibraryFields = "key,title,author_name,first_publish_year,cover_i," +
	"editions,editions.key,editions.title,editions.isbn,editions.publisher," +
	"editions.publish_date,editions.language,editions.cover_i"

var (
	workKey    = regexp.MustCompile(`^/works/OL\d{1,12}W$`)
	editionKey = regexp.MustCompile(`^/books/OL\d{1,12}M$`)
)

type olEdition struct {
	Key         text     `json:"key"`
	Title       text     `json:"title"`
	ISBN        textList `json:"isbn"`
	Publisher   textList `json:"publisher"`
	PublishDate textList `json:"publish_date"`
	Language    textList `json:"language"`
	Cover       text     `json:"cover_i"`
}

type olWork struct {
	Key      text     `json:"key"`
	Title    text     `json:"title"`
	Authors  textList `json:"author_name"`
	Year     text     `json:"first_publish_year"`
	Cover    text     `json:"cover_i"`
	Editions lenient[struct {
		Docs list[lenient[olEdition]] `json:"docs"`
	}] `json:"editions"`
}

func (c *Client) searchOpenLibrary(ctx context.Context, s search) ([]Candidate, []error, error) {
	base := orDefault(c.OpenLibraryURL, "https://openlibrary.org")
	params := url.Values{"fields": {openLibraryFields}, "limit": {strconv.Itoa(maxCandidates)}}
	if s.isbn != "" {
		params.Set("q", "isbn:"+s.isbn)
	} else {
		params.Set("title", searchWords(s.title))
		if author := searchWords(s.author); author != "" {
			params.Set("author", author)
		}
	}
	var resp struct {
		Docs *list[lenient[olWork]] `json:"docs"`
	}
	if err := c.getJSON(ctx, base, "/search.json", params, nil, &resp); err != nil {
		return nil, nil, err
	}
	// The list itself is nil if the value is not an array.
	if resp.Docs == nil || *resp.Docs == nil {
		return nil, nil, errors.New("unexpected response: no list of docs")
	}

	var found []Candidate
	var works []string // keys, parallel to found
	for _, d := range *resp.Docs {
		if key := string(d.v.Key); workKey.MatchString(key) {
			found = append(found, d.v.candidate(s.isbn))
			works = append(works, key)
		}
	}
	warnings := each(min(len(found), maxDescriptions), func(i int) error {
		var work struct {
			Description text `json:"description"`
		}
		if err := c.getJSON(ctx, base, works[i]+".json", nil, nil, &work); err != nil {
			return fmt.Errorf("description of %s: %w", works[i], err)
		}
		found[i].Description = optional(cleanDescription(string(work.Description)))
		return nil
	})
	return found, warnings, nil
}

func (w olWork) candidate(isbn string) Candidate {
	c := Candidate{
		Source:        OpenLibrary,
		SourceID:      string(w.Key),
		Title:         optional(cleanLine(string(w.Title), maxTitle)),
		Authors:       cleanNames(w.Authors),
		ISBN:          optional(isbn), // the work has it, or it would not match
		PublishedYear: findYear(string(w.Year)),
		CoverImageURL: openLibraryCover(w.Cover),
	}
	if len(w.Editions.v.Docs) == 0 {
		return c
	}
	e := w.Editions.v.Docs[0].v
	isbns := normalizeISBNs(e.ISBN)
	if !editionKey.MatchString(string(e.Key)) || isbn != "" && !slices.Contains(isbns, isbn) {
		return c // not the edition that was asked for
	}
	c.SourceID = string(e.Key)
	if title := cleanLine(string(e.Title), maxTitle); title != "" {
		c.Title = &title
	}
	if isbn == "" && len(isbns) > 0 {
		c.ISBN = &isbns[0]
	}
	c.Publisher = optional(publisherName(e.Publisher...))
	if year := findYear(e.PublishDate.first()); year != nil {
		c.PublishedYear = year
	}
	if len(e.Language) == 1 { // more than one: a bilingual book
		c.Language = languageTag(e.Language[0])
	}
	if cover := openLibraryCover(e.Cover); cover != nil {
		c.CoverImageURL = cover
	}
	return c
}

func openLibraryCover(id text) *string {
	n, err := strconv.ParseInt(string(id), 10, 64)
	if err != nil || n <= 0 { // -1 means that there is none
		return nil
	}
	return optional(fmt.Sprintf("https://covers.openlibrary.org/b/id/%d-L.jpg", n))
}
