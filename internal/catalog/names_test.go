package catalog

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

func namesOf(list []Name) []string {
	names := make([]string, len(list))
	for i, n := range list {
		names[i] = n.Name
	}
	return names
}

func TestNames(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	exec(t, d, "INSERT INTO authors (name) VALUES ('Tanpa Buku')")
	exec(t, d, "INSERT INTO tags (name) VALUES ('tanpa-buku')")
	for _, names := range [][]string{{"Pram", "andrea"}, {"Budi", "Pram"}, {"pramudya", "Élan"}, {"100% _"}} {
		addBooks(t, d, testBook{Title: "x", Authors: names, Tags: names, Series: names[0]})
	}
	addBooks(t, d, testBook{Title: "no names"})

	for _, path := range []string{"/authors", "/tags"} {
		all := decode[NamePage](t, get(t, h, 1, path)).Items
		if got, want := namesOf(all), []string{"100% _", "andrea", "Budi", "Pram", "pramudya", "Élan"}; !slices.Equal(got, want) {
			t.Errorf("%s: %q, want %q", path, got, want)
		}
		if all[3].BookCount != 2 || all[2].BookCount != 1 || all[3].ID == 0 {
			t.Errorf("%s: counts or ids are wrong: %+v", path, all)
		}
		for q, want := range map[string][]string{
			"PRAM": {"Pram", "pramudya"}, " pram ": {"Pram", "pramudya"}, "éL": {"Élan"}, "e\u0301l": {"Élan"}, "ram": {}, "%": {}, "_": {}, "100%": {"100% _"}, "*": {},
		} {
			if got := namesOf(decode[NamePage](t, get(t, h, 1, path+"?"+query("q", q))).Items); !slices.Equal(got, want) {
				t.Errorf("%s q=%q: %q, want %q", path, q, got, want)
			}
		}
	}
	want := `{"items":[` +
		`{"name":"100% _","book_count":1,"finished_count":0,"first_books":[{"id":4,"title":"x","authors":["100% _"],"cover_url":null}]},` +
		`{"name":"Budi","book_count":1,"finished_count":0,"first_books":[{"id":2,"title":"x","authors":["Budi","Pram"],"cover_url":null}]},` +
		`{"name":"Pram","book_count":1,"finished_count":0,"first_books":[{"id":1,"title":"x","authors":["Pram","andrea"],"cover_url":null}]},` +
		`{"name":"pramudya","book_count":1,"finished_count":0,"first_books":[{"id":3,"title":"x","authors":["pramudya","Élan"],"cover_url":null}]}],"next_cursor":null}`
	if got := strings.TrimSpace(get(t, h, 1, "/series").Body.String()); got != want {
		t.Errorf("/series: %s\nwant %s", got, want)
	}
	if got := strings.TrimSpace(get(t, h, 1, "/series?q=tidak").Body.String()); got != `{"items":[],"next_cursor":null}` {
		t.Errorf("no series: %s", got)
	}
	dbtest.CheckFTS(t, d)
}

func TestPublishersAndLanguages(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	addBooks(t, d, testBook{Publisher: "Mizan", Language: "id"}, testBook{Publisher: `A, "B" & C`, Language: "en"},
		testBook{Publisher: "Mizan", Language: "und"}, testBook{Publisher: "mizan", Language: "id"}, testBook{Language: "x"}, testBook{Language: "y"})
	exec(t, d, "UPDATE books SET language = '' WHERE language = 'x'")
	exec(t, d, "UPDATE books SET language = NULL, publisher = NULL WHERE language = 'y'")
	for target, want := range map[string]string{
		"/publishers?q=a":            `{"items":[{"name":"A, \"B\" \u0026 C","book_count":1}],"next_cursor":null}`,
		"/languages":                 `{"items":[{"name":"en","book_count":1},{"name":"id","book_count":2},{"name":"und","book_count":1}],"next_cursor":null}`,
		"/languages?sort=name&q=U":   `{"items":[{"name":"und","book_count":1}],"next_cursor":null}`,
		"/languages?sort=book_count": `{"items":[{"name":"id","book_count":2},{"name":"en","book_count":1},{"name":"und","book_count":1}],"next_cursor":null}`,
	} {
		if got := strings.TrimSpace(get(t, h, 1, target).Body.String()); got != want {
			t.Errorf("%s: %s\nwant %s", target, got, want)
		}
	}
	all := namesOf(decode[NamePage](t, get(t, h, 1, "/publishers?sort=book_count")).Items)
	if len(all) != 3 || all[0] != "Mizan" || all[1] != `A, "B" & C` || all[2] != "mizan" {
		t.Errorf("publishers, most used first: %q", all)
	}
	dbtest.CheckFTS(t, d)
}

func TestNamesByNumberOfBooks(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	for i, name := range []string{"c", "A", "b", strings.Repeat("😀", 200), "d", "É"} {
		for range []int{300, 2, 2, 1, 10, 1}[i] {
			addBooks(t, d, testBook{Title: "x", Tags: []string{name}, Publisher: name})
		}
	}
	want := []string{"c", "d", "A", "b", "É", strings.Repeat("😀", 200)}
	for _, path := range []string{"/tags", "/publishers"} {
		for _, limit := range []int{1, 2, 4, 6} {
			var got []string
			for cursor, n := "", 0; n < 10; n++ {
				p := decode[NamePage](t, get(t, h, 1, fmt.Sprintf("%s?sort=book_count&limit=%d&cursor=%s", path, limit, cursor)))
				got = append(got, namesOf(p.Items)...)
				if p.NextCursor == nil {
					break
				}
				if cursor = *p.NextCursor; len(cursor) > maxCursorLen {
					t.Fatalf("cursor of %d characters", len(cursor))
				}
			}
			if !slices.Equal(got, want) {
				t.Errorf("%s in pages of %d: %.60q, want %.60q", path, limit, got, want)
			}
		}
		p := decode[NamePage](t, get(t, h, 1, path+"?sort=book_count&limit=1"))
		if rec := get(t, h, 1, path+"?limit=1&cursor="+*p.NextCursor); rec.Code != 400 {
			t.Errorf("%s: cursor of the other order: status %d", path, rec.Code)
		}
	}
	dbtest.CheckFTS(t, d)
}

func TestNamePages(t *testing.T) {
	for _, path := range []string{"/authors", "/series", "/publishers"} {
		t.Run(path, func(t *testing.T) { testNamePages(t, path) })
	}
}

func testNamePages(t *testing.T, path string) {
	d := dbtest.New(t)
	h := newHandler(d)
	var want []string
	for i := range 12 {
		// Equal in the part that is compared, and as long as the contract allows.
		name := strings.Repeat("😀", 199) + string(rune('a'+i))
		if i%2 == 0 {
			name = fmt.Sprintf("nama %02d", i)
		}
		want = append(want, name)
		addBooks(t, d, testBook{Title: "x", Authors: []string{name}, Series: name, Publisher: name})
	}
	slices.Sort(want)
	var got []string
	for cursor, n := "", 0; n < 20; n++ {
		p := decode[NamePage](t, get(t, h, 1, path+"?limit=1&cursor="+cursor))
		got = append(got, namesOf(p.Items)...)
		if p.NextCursor == nil {
			break
		}
		if cursor = *p.NextCursor; len(cursor) > maxCursorLen {
			t.Fatalf("cursor of %d characters", len(cursor))
		}
		// New names before the cursor do not shift the pages.
		addBooks(t, d, testBook{Title: "x", Authors: []string{fmt.Sprint("a", n)}, Series: fmt.Sprint("a", n), Publisher: fmt.Sprint("a", n)})
	}
	if slices.Sort(got); !slices.Equal(got, want) {
		t.Errorf("%s: %d names %q, want each of %d once", path, len(got), got, len(want))
	}
	dbtest.CheckFTS(t, d)
}
