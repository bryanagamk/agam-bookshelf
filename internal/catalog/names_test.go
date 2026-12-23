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
	want := `{"items":[{"name":"100% _","book_count":1},{"name":"Budi","book_count":1},{"name":"Pram","book_count":1},{"name":"pramudya","book_count":1}],"next_cursor":null}`
	if got := strings.TrimSpace(get(t, h, 1, "/series").Body.String()); got != want {
		t.Errorf("/series: %s\nwant %s", got, want)
	}
	dbtest.CheckFTS(t, d)
}

func TestNamePages(t *testing.T) {
	for _, path := range []string{"/authors", "/series"} {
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
		addBooks(t, d, testBook{Title: "x", Authors: []string{name}, Series: name})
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
		addBooks(t, d, testBook{Title: "x", Authors: []string{fmt.Sprint("a", n)}, Series: fmt.Sprint("a", n)})
	}
	if slices.Sort(got); !slices.Equal(got, want) {
		t.Errorf("%s: %d names %q, want each of %d once", path, len(got), got, len(want))
	}
	dbtest.CheckFTS(t, d)
}
