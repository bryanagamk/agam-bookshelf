package enrich

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type googleVolume struct {
	ID   text `json:"id"`
	Info lenient[struct {
		Title         text     `json:"title"`
		Subtitle      text     `json:"subtitle"`
		Categories    textList `json:"categories"`
		Authors       textList `json:"authors"`
		Publisher     text     `json:"publisher"`
		PublishedDate text     `json:"publishedDate"`
		Description   text     `json:"description"`
		Language      text     `json:"language"`
		PrintType     text     `json:"printType"`
		Identifiers   list[lenient[struct {
			Identifier text `json:"identifier"`
		}]] `json:"industryIdentifiers"`
		Images lenient[struct {
			Thumbnail      text `json:"thumbnail"`
			SmallThumbnail text `json:"smallThumbnail"`
		}] `json:"imageLinks"`
	}] `json:"volumeInfo"`
}

var googleID = regexp.MustCompile(`^[\w-]{1,40}$`)

const (
	maxTitleWords  = 10
	maxAuthorWords = 5
	maxCoverURL    = 2000
)

// googleQueries returns the same query twice: with the documented operators, which
// apply to a single word, and in plain text. The operators are more precise, but at
// times find nothing at all, not even well-known books (as in December 2026).
func (s search) googleQueries() [2]string {
	if s.isbn != "" {
		return [2]string{"isbn:" + s.isbn, s.isbn}
	}
	var operators, plain []string
	add := func(operator, text string, limit int) {
		words := strings.Fields(searchWords(text))
		for _, w := range words[:min(len(words), limit)] {
			operators = append(operators, operator+w)
			plain = append(plain, w)
		}
	}
	add("intitle:", s.title, maxTitleWords)
	add("inauthor:", s.author, maxAuthorWords)
	return [2]string{strings.Join(operators, " "), strings.Join(plain, " ")}
}

// searchGoogleBooks sends both queries at once, since each takes more than a
// second. The plain one only counts if the other finds nothing.
func (c *Client) searchGoogleBooks(ctx context.Context, s *search) ([]Candidate, []error, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	queries := s.googleQueries()
	type answer struct {
		found []Candidate
		err   error
	}
	plain := make(chan answer, 1)
	isbn := s.isbn
	go func() {
		found, err := c.queryGoogleBooks(ctx, queries[1], isbn, true)
		plain <- answer{found, err}
	}()
	found, err := c.queryGoogleBooks(ctx, queries[0], isbn, false)
	if err == nil && len(selectCandidates(found)) > 0 {
		return found, nil, nil
	}
	second := <-plain
	if second.err != nil {
		return nil, nil, errors.Join(err, fmt.Errorf("plain text query: %w", second.err))
	}
	if err != nil {
		return second.found, []error{err}, nil
	}
	return second.found, nil, nil
}

// queryGoogleBooks drops volumes with another ISBN than isbn, if that is set,
// and with needISBN also those that do not say.
func (c *Client) queryGoogleBooks(ctx context.Context, q, isbn string, needISBN bool) ([]Candidate, error) {
	// There is no printType: the documentation disagrees on the spelling of its
	// values. Magazines are dropped below.
	params := url.Values{"q": {q}, "maxResults": {strconv.Itoa(maxCandidates)}}
	// In the URL the key would end up in errors and logs.
	header := http.Header{"X-Goog-Api-Key": {c.GoogleAPIKey.Reveal()}}
	var resp struct {
		TotalItems *text                       `json:"totalItems"`
		Items      list[lenient[googleVolume]] `json:"items"` // absent if there are none
	}
	base := orDefault(c.GoogleBooksURL, "https://www.googleapis.com")
	if err := c.getJSON(ctx, base, "/books/v1/volumes", params, header, &resp); err != nil {
		return nil, c.redact(err)
	}
	if resp.TotalItems == nil && resp.Items == nil {
		return nil, errors.New("unexpected response: no items")
	}
	var found []Candidate
	for _, item := range resp.Items {
		info := item.v.Info.v
		if !googleID.MatchString(string(item.v.ID)) || strings.EqualFold(string(info.PrintType), "magazine") {
			continue
		}
		var ids textList
		for _, id := range info.Identifiers {
			ids = append(ids, string(id.v.Identifier))
		}
		isbns := normalizeISBNs(ids)
		cand := Candidate{
			Source:        GoogleBooks,
			SourceID:      string(item.v.ID),
			Title:         optional(cleanLine(string(info.Title), maxTitle)),
			Authors:       cleanNames(info.Authors),
			Description:   optional(cleanDescription(string(info.Description))),
			Publisher:     optional(publisherName(string(info.Publisher))),
			PublishedYear: findYear(string(info.PublishedDate)),
			Language:      languageTag(string(info.Language)),
			CoverImageURL: googleCover(string(info.Images.v.Thumbnail)),
			Tags:          cleanTags(info.Categories),
			subtitle:      string(info.Subtitle),
		}
		if cand.CoverImageURL == nil {
			cand.CoverImageURL = googleCover(string(info.Images.v.SmallThumbnail))
		}
		switch {
		case isbn != "" && slices.Contains(isbns, isbn):
			cand.ISBN = &isbn
		case isbn != "" && (needISBN || len(isbns) > 0):
			continue // another book
		case len(isbns) > 0:
			cand.ISBN = &isbns[0]
		}
		found = append(found, cand)
	}
	return found, nil
}

// redact removes the API key from an error. We never put it there, but errors
// quote redirect targets and malformed responses, which could echo it. The
// original error is dropped then, so that it cannot be unwrapped.
func (c *Client) redact(err error) error {
	key := c.GoogleAPIKey.Reveal()
	text := err.Error()
	clean := text
	for _, s := range []string{key, url.QueryEscape(key), url.PathEscape(key)} {
		clean = strings.ReplaceAll(clean, s, c.GoogleAPIKey.String())
	}
	if clean == text {
		return err
	}
	return errors.New(clean)
}

// googleCover accepts only Google's cover host. The API returns http URLs, but
// the host supports https.
func googleCover(s string) *string {
	u, err := url.Parse(s)
	if err != nil || u.Host != "books.google.com" || u.User != nil || u.Scheme != "http" && u.Scheme != "https" {
		return nil
	}
	u.Scheme = "https"
	q := u.Query()
	q.Del("edge") // a curled page corner
	u.RawQuery = q.Encode()
	if s = u.String(); len(s) > maxCoverURL {
		return nil
	}
	return &s
}
