package enrich

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
)

type googleVolume struct {
	ID   text `json:"id"`
	Info lenient[struct {
		Title         text     `json:"title"`
		Authors       textList `json:"authors"`
		Publisher     text     `json:"publisher"`
		PublishedDate text     `json:"publishedDate"`
		Description   text     `json:"description"`
		Language      text     `json:"language"`
		Identifiers   lenient[[]lenient[struct {
			Identifier text `json:"identifier"`
		}]] `json:"industryIdentifiers"`
		Images lenient[struct {
			Thumbnail      text `json:"thumbnail"`
			SmallThumbnail text `json:"smallThumbnail"`
		}] `json:"imageLinks"`
	}] `json:"volumeInfo"`
}

func (c *Client) searchGoogleBooks(ctx context.Context, s search) ([]Candidate, []error, error) {
	q := "isbn:" + s.isbn
	if s.isbn == "" {
		q = "intitle:" + searchWords(s.title)
		if author := searchWords(s.author); author != "" {
			q += " inauthor:" + author
		}
	}
	params := url.Values{"q": {q}, "maxResults": {strconv.Itoa(maxCandidates)}, "printType": {"books"}}
	header := http.Header{}
	if c.GoogleAPIKey != "" {
		header.Set("X-Goog-Api-Key", c.GoogleAPIKey) // in the URL it would end up in errors
	}
	var resp struct {
		TotalItems *text                   `json:"totalItems"`
		Items      []lenient[googleVolume] `json:"items"` // absent if there are none
	}
	base := orDefault(c.GoogleBooksURL, "https://www.googleapis.com")
	if err := c.getJSON(ctx, base, "/books/v1/volumes", params, header, &resp); err != nil {
		return nil, nil, err
	}
	if resp.TotalItems == nil && resp.Items == nil {
		return nil, nil, errors.New("unexpected response: no items")
	}
	var found []Candidate
	for _, item := range resp.Items {
		info := item.v.Info.v
		var ids textList
		for _, id := range info.Identifiers.v {
			ids = append(ids, string(id.v.Identifier))
		}
		isbns := normalizeISBNs(ids)
		cand := Candidate{
			Source:        GoogleBooks,
			SourceID:      cleanLine(string(item.v.ID), maxName),
			Title:         optional(cleanLine(string(info.Title), maxTitle)),
			Authors:       cleanNames(info.Authors),
			Description:   optional(cleanDescription(string(info.Description))),
			Publisher:     optional(cleanLine(string(info.Publisher), maxName)),
			PublishedYear: findYear(string(info.PublishedDate)),
			Language:      languageTag(string(info.Language)),
			CoverImageURL: googleCover(string(info.Images.v.Thumbnail)),
		}
		if cand.CoverImageURL == nil {
			cand.CoverImageURL = googleCover(string(info.Images.v.SmallThumbnail))
		}
		switch {
		case s.isbn != "" && slices.Contains(isbns, s.isbn):
			cand.ISBN = &s.isbn
		case s.isbn != "" && len(isbns) > 0:
			continue // another book
		case len(isbns) > 0:
			cand.ISBN = &isbns[0]
		}
		found = append(found, cand)
	}
	return found, nil, nil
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
	return optional(u.String())
}
