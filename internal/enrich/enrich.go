// Package enrich looks up book metadata, for the "Fetch Info" button and for new
// books: Google Books first if there is an API key for it, then Open Library.
// New papers are looked up in Crossref by their DOI. It
// only returns candidates and stores nothing. The JSON form of Result is EnrichResponse in
// api/components/schemas/books.yaml.
package enrich

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
)

var (
	// ErrNoQuery means that there is neither a valid ISBN nor a usable title (API:
	// 422 missing_query).
	ErrNoQuery = errors.New("enrich: no valid ISBN and no title to search for")
	// ErrUnavailable means that every active provider failed (API: 502
	// upstream_error). It wraps their errors.
	ErrUnavailable = errors.New("enrich: all providers failed")
)

// Source names a provider.
type Source string

// The providers.
const (
	OpenLibrary Source = "open_library"
	GoogleBooks Source = "google_books"
	Crossref    Source = "crossref" // only for MatchPaper
)

// Query says what to search for. A valid ISBN is enough and wins over title and
// author; an author alone is not enough.
type Query struct {
	ISBN, Title, Author string
}

// EffectiveQuery is the cleaned query that found the candidates: Open Library may
// be asked again without subtitle or author. The ISBN has 13 digits, or is nil if
// the given one was not valid. If it is set, title and author were not searched for.
type EffectiveQuery struct {
	ISBN   *string `json:"isbn"`
	Title  *string `json:"title"`
	Author *string `json:"author"`
}

// Candidate is one match. What the provider does not know is nil. All values
// satisfy the constraints of BookUpdate.
type Candidate struct {
	Source        Source   `json:"source"`
	SourceID      string   `json:"source_id"`
	Title         *string  `json:"title"`
	Authors       []string `json:"authors"` // never nil
	Description   *string  `json:"description"`
	ISBN          *string  `json:"isbn"` // 13 digits
	Publisher     *string  `json:"publisher"`
	PublishedYear *int     `json:"published_year"`
	Language      *string  `json:"language"` // BCP 47
	CoverImageURL *string  `json:"cover_image_url"`
	Tags          []string `json:"tags"` // never nil

	subtitle   string // for Match
	familyName string // of the first author, for MatchPaper
}

// Result has at most 10 candidates, all from the same provider, best first.
type Result struct {
	Query      EffectiveQuery `json:"query"`
	Candidates []Candidate    `json:"candidates"` // never nil
	// Warnings are failures that did not prevent a result, for the log.
	Warnings []error `json:"-"`
}

const (
	maxCandidates = 10
	maxResponse   = 512 << 10 // usual responses have less than 50 KB
	maxRedirects  = 3
	// userAgent deliberately does not identify the project or its owner.
	userAgent = "book-metadata-client/1.0"

	// totalTimeout includes the fallback, which has at least the difference: Open
	// Library is slower and may need several searches. Without a key for Google, it
	// has all of it.
	totalTimeout  = 5 * time.Second
	googleTimeout = 3 * time.Second
)

// Client queries the providers. The zero value is ready to use. A Client is
// safe for concurrent use if its fields are not changed.
type Client struct {
	HTTPClient     *http.Client // its CheckRedirect is not used
	OpenLibraryURL string       // default https://openlibrary.org
	GoogleBooksURL string       // default https://www.googleapis.com
	CrossrefURL    string       // default https://api.crossref.org
	// GoogleAPIKey is optional. Google Books refuses requests without one, so it
	// is only asked if this is set. The key never appears in errors.
	GoogleAPIKey config.Secret

	total, google, crossref time.Duration // for tests
}

// Search asks Google Books (if there is a key), and Open Library if that fails,
// takes too long or finds nothing. Finding nothing is not an error. If at least one provider
// answered, failures are in Result.Warnings; if none did, the error is
// ErrUnavailable. If ctx ends first, the error is that of ctx.
func (c *Client) Search(ctx context.Context, q Query) (Result, error) {
	s, ok := newSearch(q)
	if !ok {
		return Result{}, ErrNoQuery
	}
	return c.run(ctx, s, func(found []Candidate) []Candidate {
		// Google mixes in unrelated books. They are kept, but not on top.
		var matching, others []Candidate
		for _, f := range found {
			if s.matches(f) {
				matching = append(matching, f)
			} else {
				others = append(others, f)
			}
		}
		return append(matching, others...)
	})
}

// run asks the providers until accept, which gets the candidates of one of them,
// keeps some.
func (c *Client) run(ctx context.Context, s search, accept func([]Candidate) []Candidate) (Result, error) {
	parent := ctx
	ctx, cancel := context.WithTimeout(ctx, orDefault(c.total, totalTimeout))
	defer cancel()

	type provider struct {
		source  Source
		timeout time.Duration // 0: only the total one
		// search may change the search to the one that found the candidates.
		search func(context.Context, *search) (candidates []Candidate, warnings []error, err error)
	}
	var providers []provider
	if c.GoogleAPIKey != "" {
		providers = append(providers, provider{GoogleBooks, orDefault(c.google, googleTimeout), c.searchGoogleBooks})
	}
	providers = append(providers, provider{OpenLibrary, 0, c.searchOpenLibrary})

	res := Result{Query: s.effective(), Candidates: []Candidate{}}
	answered := false
	for _, p := range providers {
		pctx, cancel := context.WithCancel(ctx)
		if p.timeout > 0 {
			pctx, cancel = context.WithTimeout(ctx, p.timeout)
		}
		used := s
		found, warnings, err := p.search(pctx, &used)
		cancel()
		if parent.Err() != nil {
			return Result{}, parent.Err()
		}
		if err != nil {
			warnings = append(warnings, err)
		}
		for _, w := range warnings {
			res.Warnings = append(res.Warnings, fmt.Errorf("%s: %w", p.source, w))
		}
		answered = answered || err == nil
		if found = accept(selectCandidates(found)); len(found) > 0 {
			res.Query, res.Candidates = used.effective(), found
			return res, nil
		}
	}
	if !answered {
		return Result{}, fmt.Errorf("%w: %w", ErrUnavailable, errors.Join(res.Warnings...))
	}
	return res, nil
}

func orDefault[T comparable](v, def T) T {
	var zero T
	if v == zero {
		return def
	}
	return v
}

// search is a cleaned query: either isbn or title is set.
type search struct{ isbn, title, author string }

func newSearch(q Query) (search, bool) {
	s := search{title: cleanLine(q.Title, maxTitle), author: cleanLine(q.Author, maxName)}
	s.isbn, _ = NormalizeISBN(q.ISBN)
	if s.isbn == "" {
		s.isbn = titleISBN(s.title)
	}
	return s, s.isbn != "" || searchWords(s.title) != ""
}

func (s search) effective() EffectiveQuery {
	return EffectiveQuery{ISBN: optional(s.isbn), Title: optional(s.title), Author: optional(s.author)}
}

// A subtitle or an addition such as "(2nd edition)" may begin at these characters.
// Other dashes than an em dash need spaces around them.
var (
	subtitleStart  = regexp.MustCompile(`[:;(\[：；（［]`)
	dashOrSubtitle = regexp.MustCompile(subtitleStart.String() + `|[—―]|\s\p{Pd}+\s`)
)

// mainTitle returns the title without subtitle, or all of it if that is not
// possible. In "A - B" without a known author, A may just as well be the author, so
// that is not split.
func mainTitle(title, author string) string {
	start := subtitleStart
	if searchWords(author) != "" {
		start = dashOrSubtitle
	}
	at := start.FindStringIndex(title)
	if at == nil {
		return title
	}
	main := strings.TrimSpace(title[:at[0]])
	if words := searchWords(main); words == "" || strings.EqualFold(words, searchWords(author)) {
		return title
	}
	return main
}

// searchWords removes the query syntax of both providers from s, so that a
// title such as `Go: "The Good" (1-2) OR else` is searched for as plain words.
// Words without letters and digits, such as a dash, are dropped: nothing matches
// them.
func searchWords(s string) string {
	words := strings.FieldsFunc(s, func(r rune) bool {
		return r <= ' ' || strings.ContainsRune(`+-&|!(){}[]^"~*?:\/<>=,;`, r)
	})
	kept := words[:0]
	for _, w := range words {
		if !strings.ContainsFunc(w, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }) {
			continue
		}
		if w == "AND" || w == "OR" || w == "NOT" || w == "TO" {
			w = strings.ToLower(w)
		}
		kept = append(kept, w)
	}
	return strings.Join(kept, " ")
}

// selectCandidates drops duplicates and candidates without title.
func selectCandidates(all []Candidate) []Candidate {
	var kept []Candidate
	seen := map[string]bool{}
	for _, c := range all {
		if c.Title == nil || c.SourceID == "" {
			continue
		}
		// Editions that differ in what the user can see are kept.
		author, year := "", 0
		if len(c.Authors) > 0 {
			author = c.Authors[0]
		}
		if c.PublishedYear != nil {
			year = *c.PublishedYear
		}
		keys := []string{"id " + c.SourceID, strings.ToLower(fmt.Sprintf("book %q %q %q %q %d",
			*c.Title, author, value(c.Publisher), value(c.Language), year))}
		if c.ISBN != nil {
			keys = append(keys, "isbn "+*c.ISBN)
		}
		duplicate := false
		for _, k := range keys {
			duplicate = duplicate || seen[k]
			seen[k] = true
		}
		if duplicate {
			continue
		}
		if kept = append(kept, c); len(kept) == maxCandidates {
			break
		}
	}
	return kept
}

// getJSON fetches base+path. Errors may quote what the provider sent.
func (c *Client) getJSON(ctx context.Context, base, path string, params url.Values, header http.Header, v any) error {
	u := strings.TrimRight(base, "/") + path
	if len(params) > 0 {
		u += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	for k, values := range header {
		req.Header[k] = values
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")

	client := http.Client{}
	if c.HTTPClient != nil {
		client = *c.HTTPClient
	}
	client.CheckRedirect = checkRedirect
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return statusError(resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil {
		return fmt.Errorf("read response: %w", err)
	}
	if len(b) > maxResponse {
		return fmt.Errorf("response larger than %d bytes", maxResponse)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// This cannot be interrupted, but is quick: see list.
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

// statusError is an HTTP status other than 200.
type statusError int

func (e statusError) Error() string { return fmt.Sprintf("status %d", int(e)) }

func checkRedirect(req *http.Request, via []*http.Request) error {
	first := via[0].URL
	if req.URL.Host != first.Host || req.URL.Scheme != first.Scheme {
		return fmt.Errorf("redirect to another host: %s", req.URL.Host)
	}
	if len(via) > maxRedirects {
		return errors.New("too many redirects")
	}
	return nil
}

// each runs f for 0..n-1 at the same time and returns the errors.
func each(n int, f func(i int) error) []error {
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() { errs[i] = f(i) })
	}
	wg.Wait()
	var failed []error
	for _, err := range errs {
		if err != nil {
			failed = append(failed, err)
		}
	}
	return failed
}
