package enrich

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestFindISBN(t *testing.T) {
	for text, want := range map[string]string{
		"978-3-030-33687-5.pdf":            "9783030336875",
		"9783030336875_Buildings.pdf":      "9783030336875",
		"Buku (ISBN 978 3 030 33687 5)":    "9783030336875",
		"978-3-030-33687-5_12.pdf":         "", // a chapter
		"978-3-030-33687-6":                "", // wrong check digit
		"19783030336875":                   "", // part of a longer number
		"0134494164":                       "", // may be anything
		"ISBN 0-13-449416-4":               "9780134494166",
		"isbn-10: 0134494164, cetakan 2":   "9780134494166",
		"Clean Architecture 2017":          "",
		"978-3-030-33687-6 9780134494166x": "9780134494166",
	} {
		if got := FindISBN("", text); got != want {
			t.Errorf("%q: got %q, want %q", text, got, want)
		}
	}
}

func TestCleanTags(t *testing.T) {
	got := cleanTags([]string{
		"Architecture / Buildings / Public, Commercial & Industrial", "ARCHITECTURE", "Science fiction", "Accessible book",
		"series:Dune", "Large type books", "1984", strings.Repeat("a", 51), "Education / General",
	})
	if want := []string{"Architecture", "Buildings", "Science fiction", "Education"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func volume(id, title, subtitle, author, year string) string {
	return fmt.Sprintf(`{"id":%q,"volumeInfo":{"title":%q,"subtitle":%q,"authors":[%q],"publishedDate":%q}}`, id, title, subtitle, author, year)
}

func TestMatch(t *testing.T) {
	clean := volume("clean", "Clean Architecture", "A Craftsman's Guide", "Robert C. Martin", "2017")
	for name, tt := range map[string]struct {
		title, author string
		volumes       []string
		want          string // id, or "" for no match
	}{
		"same":                      {"Clean Architecture", "Robert C. Martin", []string{clean}, "clean"},
		"second result":             {"clean architecture", "Martin, Robert", []string{volume("x", "Clean Code", "", "Robert C. Martin", ""), clean}, "clean"},
		"subtitle in the file":      {"Clean Architecture: Panduan Lain", "Robert Martin", []string{clean}, "clean"},
		"another author":            {"Clean Architecture", "Budi Santoso", []string{clean}, ""},
		"another title":             {"Clean Architecture in Go", "Robert C. Martin", []string{clean}, ""},
		"part of the title":         {"Architecture", "Robert C. Martin", []string{clean}, ""},
		"file name with author":     {"Clean Architecture - Robert C. Martin (2017)", "", []string{clean}, "clean"},
		"without author":            {"Clean Architecture", "", []string{clean}, "clean"},
		"several authors possible":  {"Machine Learning", "", []string{volume("a", "Machine Learning", "", "Tom Mitchell", ""), volume("b", "Machine Learning", "", "Ethem Alpaydin", "")}, ""},
		"one word without author":   {"Dune", "", []string{volume("a", "Dune", "", "Frank Herbert", "")}, ""},
		"one word with author":      {"Dune", "Frank Herbert", []string{volume("a", "Dune", "", "Frank Herbert", "")}, "a"},
		"another volume":            {"Kalkulus: Jilid 2", "Purcell", []string{volume("a", "Kalkulus", "Jilid 1", "Edwin Purcell", "")}, ""},
		"volume the file is not":    {"Kalkulus", "Purcell", []string{volume("a", "Kalkulus 2", "", "Edwin Purcell", "")}, ""},
		"accents and punctuation":   {"L'Étranger", "Camus", []string{volume("a", "L’etranger", "", "Albert Camus", "")}, "a"},
		"the most complete edition": {"Dune", "Frank Herbert", []string{volume("a", "Dune", "", "Frank Herbert", ""), volume("b", "Dune", "", "Frank Herbert", "1965")}, "b"},
	} {
		t.Run(name, func(t *testing.T) {
			gb := newProvider(t, reply(200, `{"items":[`+strings.Join(tt.volumes, ",")+`]}`))
			ol := newProvider(t, reply(200, olEmpty))
			c := Client{OpenLibraryURL: ol.URL, GoogleBooksURL: gb.URL, GoogleAPIKey: "k"}
			got, warnings, err := c.Match(context.Background(), Query{Title: tt.title, Author: tt.author})
			if err != nil || len(warnings) > 0 {
				t.Fatal(err, warnings)
			}
			id := ""
			if got != nil {
				id = got.SourceID
			}
			if id != tt.want {
				t.Errorf("got %q, want %q", id, tt.want)
			}
			if (len(ol.requests()) == 0) != (tt.want != "") {
				t.Errorf("%d requests to Open Library", len(ol.requests()))
			}
		})
	}
}

func TestMatchByISBN(t *testing.T) {
	const isbn = "9783030336875"
	edition := `{"items":[{"id":"g","volumeInfo":{"title":"Buildings for Education","industryIdentifiers":[{"identifier":"` + isbn + `"}]}}]}`
	gb := newProvider(t, reply(200, edition))
	ol := newProvider(t, reply(200, olEmpty))
	// A new one each time: the second query to Google may still be ending when
	// Match returns, so the fields of a Client must not change.
	client := func(openLibrary, google string) *Client {
		return &Client{OpenLibraryURL: openLibrary, GoogleBooksURL: google, GoogleAPIKey: "k"}
	}
	c := client(ol.URL, gb.URL)
	// The title of the file does not matter then, and may be the ISBN itself.
	for _, q := range []Query{{ISBN: isbn, Title: "scan001"}, {Title: "978-3-030-33687-5"}} {
		if got, _, err := c.Match(context.Background(), q); err != nil || got == nil || got.SourceID != "g" {
			t.Errorf("%+v: got %+v, %v", q, got, err)
		}
	}
	// A volume that does not say its ISBN is not certain enough.
	gb = newProvider(t, reply(200, gbOne))
	c = client(ol.URL, gb.URL)
	if got, _, err := c.Match(context.Background(), Query{ISBN: isbn}); err != nil || got != nil {
		t.Errorf("got %+v, %v", got, err)
	}
	// Not found by ISBN: by title, in Open Library if Google does not have it.
	c = client(newProvider(t, openLibraryFixture(t)).URL, newProvider(t, reply(200, gbEmpty)).URL)
	got, _, err := c.Match(context.Background(), Query{ISBN: "123", Title: "Bumi Manusia", Author: "Pramoedya Ananta Toer"})
	if err != nil || got == nil || got.Source != OpenLibrary {
		t.Errorf("got %+v, %v", got, err)
	}
	c = client("http://127.0.0.1:1", "http://127.0.0.1:1")
	if got, _, err := c.Match(context.Background(), Query{Title: "x"}); got != nil || !errors.Is(err, ErrUnavailable) {
		t.Errorf("got %+v, %v", got, err)
	}
}
