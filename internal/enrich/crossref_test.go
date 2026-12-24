package enrich

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFindDOIs(t *testing.T) {
	for text, want := range map[string][]string{
		"https://doi.org/10.1038/nature14539":                            {"10.1038/nature14539"},
		"Nature 521 (2015). doi:10.1038/NATURE14539.":                    {"10.1038/nature14539"},
		"(10.1016/S0140-6736(20)30183-5), 10.1016/s0140-6736(20)30183-5": {"10.1016/s0140-6736(20)30183-5"},
		"10.1038_nature14539":                                            {"10.1038/nature14539"},
		"10.1007_978-3-030-33687-5_12":                                   {"10.1007/978-3-030-33687-5_12"},
		"10.1234/abc”, and 10.5678/x-1;":                                 {"10.1234/abc", "10.5678/x-1"},
		"version 10.12/3, 110.1038/x, 1.10.1038/x, 10.1038/ y":           nil,
		"10.1234/" + strings.Repeat("a", 300):                            nil,
	} {
		if got := findDOIs(text); !slices.Equal(got, want) {
			t.Errorf("%q: got %q, want %q", text, got, want)
		}
	}
}

const paper = `{"message":{"DOI":"10.1038/nature14539","type":"journal-article","title":["Deep <i>learning</i> &amp; more"],
	"container-title":["Nature"],"publisher":"Springer","language":"en","ISBN":["9780134494166"],"issued":{"date-parts":[[2015,5,27]]},
	"abstract":"<jats:title>Abstract</jats:title><jats:p>Deep learning allows <jats:italic>models</jats:italic>.</jats:p><jats:p>Second.</jats:p>",
	"author":[{"given":"Yann","family":"LeCun"},{"given":"Yoshua","family":"Bengio"},{"name":"The Group"}]}}`

func crossrefWork(title, family string) string {
	return fmt.Sprintf(`{"message":{"type":"journal-article","title":[%q],"author":[{"given":"A.","family":%q}],"issued":{"date-parts":[[null]]}}}`, title, family)
}

func TestMatchPaper(t *testing.T) {
	works := map[string]string{
		"10.1038/nature14539": paper,
		"10.1/none":           `{"message":{"title":[]}}`,
		"10.1111/comment":     crossrefWork("Comment on Deep learning & more", "LeCun"),
		"10.1111/editorial":   `{"message":{"title":["Editorial"]}}`,
		"10.1111/finite":      crossrefWork("Finite Differ\u00adence Effi\u0301cient", "Müller"),
		"10.1111/slash(1)/x":  crossrefWork("Slashes", "Budi"),
	}
	const deep, own = "Deep learn-\ning & more\nYann LeCun1, Yoshua Bengio2\n", "10.1038/nature14539"
	for name, tt := range map[string]struct {
		about, page string
		want        string // title
		requests    int
	}{
		"no DOI":                  {"Deep learning", deep, "", 0},
		"file name":               {"10.1038_nature14539", "", "Deep learning & more", 1},
		"first page":              {"unduhan", deep + "doi.org/" + own, "Deep learning & more", 1},
		"cited":                   {"", "Another paper\nBudi\n" + own, "", 1},
		"cited with its title":    {"", "Another paper\nBudi\n" + strings.Repeat("text ", 700) + deep + own, "", 1},
		"title without author":    {"", "Deep learning & more in schools\nBudi\n" + own, "", 1},
		"a longer title":          {"", "Comment on\n" + deep + own + " 10.1111/comment", "Comment on Deep learning & more", 2},
		"without author":          {"", "Editorial\n10.1111/editorial", "", 1},
		"unknown DOI":             {"10.1111/nope", deep, "", 1},
		"unknown, then page":      {"10.1111/nope", deep + own, "Deep learning & more", 2},
		"ligatures and accents":   {"", "Finite Diﬀerence Eﬃcient\nJ. Mu\u0308ller\n10.1111/finite", "Finite Difference Eff\u00edcient", 1},
		"slashes and parentheses": {"10.1111/slash(1)/x", "", "Slashes", 1},
		"many":                    {"10.1111/a 10.1111/b 10.1111/c 10.1111/d", "", "", 3},
	} {
		t.Run(name, func(t *testing.T) {
			p := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				doi, _ := url.PathUnescape(strings.TrimPrefix(r.URL.EscapedPath(), "/works/"))
				if strings.Contains(strings.TrimPrefix(r.URL.EscapedPath(), "/works/"), "/") {
					t.Errorf("not escaped: %s", r.URL)
				}
				if body, ok := works[doi]; ok {
					reply(200, body)(w, r)
				} else {
					reply(404, "Resource not found.")(w, r)
				}
			})
			c := Client{CrossrefURL: p.URL}
			got, warnings := c.MatchPaper(context.Background(), []string{tt.about}, tt.page)
			title := ""
			if got != nil {
				title = *got.Title
			}
			if title != tt.want || len(warnings) != 0 || len(p.requests()) != tt.requests {
				t.Errorf("got %q, %v after %d requests; want %q after %d", title, warnings, len(p.requests()), tt.want, tt.requests)
			}
		})
	}
}

func TestPaperFields(t *testing.T) {
	p := newProvider(t, reply(200, paper))
	c := Client{CrossrefURL: p.URL}
	got, _ := c.MatchPaper(context.Background(), []string{"10.1038/nature14539"}, "")
	str, year := func(s string) *string { return &s }, 2015
	want := &Candidate{
		Source: Crossref, SourceID: "10.1038/nature14539", Title: str("Deep learning & more"),
		Authors: []string{"Yann LeCun", "Yoshua Bengio", "The Group"}, Description: str("Deep learning allows models.\nSecond."),
		Publisher: str("Springer"), PublishedYear: &year, Language: str("en"), Tags: []string{"Nature"}, familyName: "LeCun",
	} // no ISBN: that is of a whole book
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v", got)
	}

	p = newProvider(t, reply(200, strings.Replace(paper, "journal-article", "monograph", 1)))
	c.CrossrefURL = p.URL
	if got, _ = c.MatchPaper(context.Background(), []string{"10.1038/nature14539"}, ""); value(got.ISBN) != "9780134494166" || len(got.Tags) != 0 {
		t.Errorf("a book: %+v", got)
	}
}

func TestCrossrefFailures(t *testing.T) {
	for name, h := range map[string]http.HandlerFunc{
		"status": reply(429, ""), "no JSON": reply(200, "<html>"), "no message": reply(200, "{}"), "hangs": hang,
	} {
		t.Run(name, func(t *testing.T) {
			c := Client{CrossrefURL: newProvider(t, h).URL, crossref: 100 * time.Millisecond}
			if got, warnings := c.MatchPaper(context.Background(), []string{"10.1038/x"}, ""); got != nil || len(warnings) != 1 {
				t.Errorf("got %+v, %v", got, warnings)
			}
		})
	}
}
