package catalog

import (
	"cmp"
	"fmt"
	"math/rand/v2"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

type startedSeries struct {
	Items []StartedSeries `json:"items"`
}

// started returns what listContinueSeries says, as "name finished/all next".
func started(t testing.TB, d *db.DB, userID int64, params string) []string {
	t.Helper()
	list := []string{}
	for _, s := range decode[startedSeries](t, get(t, newHandler(d), userID, "/series/continue"+params)).Items {
		list = append(list, fmt.Sprintf("%s %d/%d %s", s.Name, s.FinishedCount, s.BookCount, s.NextBook.Title))
	}
	return list
}

// piles returns what listSeries says, as "name finished/all titles of the first books".
func piles(t testing.TB, d *db.DB, userID int64, params string) []string {
	t.Helper()
	list := []string{}
	for _, s := range decode[SeriesPage](t, get(t, newHandler(d), userID, "/series"+params)).Items {
		var titles []string
		for _, b := range s.FirstBooks {
			titles = append(titles, b.Title)
		}
		list = append(list, fmt.Sprintf("%s %d/%d %s", s.Name, s.FinishedCount, s.BookCount, strings.Join(titles, " ")))
	}
	return list
}

func wantList(t testing.TB, what string, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Errorf("%s: got %q, want %q", what, got, want)
	}
}

func TestSeriesProgress(t *testing.T) {
	type book struct {
		title  string
		number any
		status string // "" = never opened
	}
	for name, tt := range map[string]struct {
		books []book
		next  string // "" = not listed
		pile  string
	}{
		"nothing opened":         {[]book{{"a", 1, ""}, {"b", 2, ""}}, "", "0/2 a b"},
		"the next one":           {[]book{{"a", 1, "finished"}, {"b", 2, ""}, {"c", 3, ""}}, "1/3 b", "1/3 a b c"},
		"set back to unread":     {[]book{{"a", 1, "finished"}, {"b", 2, "unread"}}, "1/2 b", "1/2 a b"},
		"only unread again":      {[]book{{"a", 1, "unread"}, {"b", 2, ""}}, "", "0/2 a b"},
		"being read":             {[]book{{"a", 1, "finished"}, {"b", 2, "reading"}, {"c", 3, ""}}, "", "1/3 a b c"},
		"being read further on":  {[]book{{"a", 1, "finished"}, {"b", 2, ""}, {"c", 3, "reading"}}, "", "1/3 a b c"},
		"all finished":           {[]book{{"a", 1, "finished"}, {"b", nil, "finished"}}, "", "2/2 a b"},
		"one book, finished":     {[]book{{"a", 1, "finished"}}, "", "1/1 a"},
		"one book":               {[]book{{"a", 1, ""}}, "", "0/1 a"},
		"a skipped one":          {[]book{{"c", 3, "finished"}, {"b", 2, ""}, {"a", 1, "finished"}}, "2/3 b", "2/3 a b c"},
		"last one first":         {[]book{{"b", 2, "finished"}, {"a", 1, ""}}, "1/2 a", "1/2 a b"},
		"fractions":              {[]book{{"c", 2, ""}, {"b", 1.5, ""}, {"a", 1, "finished"}}, "1/3 b", "1/3 a b c"},
		"as numbers, not text":   {[]book{{"c", 10, ""}, {"b", 9, ""}, {"a", 1, "finished"}}, "1/3 b", "1/3 a b c"},
		"below one":              {[]book{{"c", 1, "finished"}, {"b", 0, ""}, {"a", -1, "finished"}}, "2/3 b", "2/3 a b c"},
		"same number, by title":  {[]book{{"C", 2, ""}, {"b", 2, ""}, {"a", 1, "finished"}}, "1/3 b", "1/3 a b C"},
		"same number and title":  {[]book{{"b", 1, "finished"}, {"b", 1, ""}}, "1/2 b", "1/2 b b"},
		"without a number: last": {[]book{{"a", nil, ""}, {"z", 99, ""}, {"b", 1, "finished"}}, "1/3 z", "1/3 b z a"},
		"only one without left":  {[]book{{"a", nil, ""}, {"b", 1, "finished"}}, "1/2 a", "1/2 b a"},
		"no numbers, by title":   {[]book{{"c", nil, ""}, {"b", nil, ""}, {"a", nil, "finished"}}, "1/3 b", "1/3 a b c"},
		"at most three covers":   {[]book{{"d", 4, ""}, {"e", nil, ""}, {"c", 3, "finished"}, {"b", 2, "finished"}, {"a", 1, "finished"}}, "3/5 d", "3/5 a b c"},
	} {
		t.Run(name, func(t *testing.T) {
			d := dbtest.New(t)
			addUser(t, d, 1)
			addUser(t, d, 2)
			// Another series and a book without one change nothing, and neither does another user.
			addBooks(t, d, testBook{Title: "0", Series: "lain"}, testBook{Title: "0"})
			setProgress(t, d, 1, 2, "finished", testTime)
			for _, b := range tt.books {
				id := addBooks(t, d, testBook{Title: b.title, Series: "S", SeriesIndex: b.number})[0]
				if b.status != "" {
					setProgress(t, d, 1, id, b.status, testTime)
				}
				setProgress(t, d, 2, id, "finished", testTime)
			}
			var want []string
			if tt.next != "" {
				want = []string{"S " + tt.next}
			}
			wantList(t, "next", started(t, d, 1, ""), want...)
			wantList(t, "next of the other user", started(t, d, 2, ""))
			wantList(t, "piles", piles(t, d, 1, "?q=S"), "S "+tt.pile)
		})
	}
}

func TestContinueSeriesOrderAndLimit(t *testing.T) {
	d := dbtest.New(t)
	addUser(t, d, 1)
	// The two books of a series are finished on these days; the last book is not.
	for _, s := range []struct {
		name string
		days [2]int
	}{{"lama", [2]int{1, 2}}, {"b sama", [2]int{5, 3}}, {"a sama", [2]int{4, 5}}, {"baru", [2]int{9, 1}}, {"B sama", [2]int{5, 5}}} {
		list := addBooks(t, d, testBook{Title: "1", Series: s.name, SeriesIndex: 1}, testBook{Title: "2", Series: s.name, SeriesIndex: 2}, testBook{Title: "3", Series: s.name})
		for i, day := range s.days {
			setProgress(t, d, 1, list[i], "finished", testTime)
			exec(t, d, "UPDATE reading_progress SET client_updated_at = ? WHERE book_id = ?", testTime.AddDate(0, 0, day), list[i])
		}
		// What is unread again does not count, however new it is.
		setProgress(t, d, 1, list[2], "unread", testTime.AddDate(1, 0, 0))
		exec(t, d, "UPDATE reading_progress SET client_updated_at = ? WHERE book_id = ?", testTime.AddDate(0, 0, 30-s.days[0]), list[2])
	}
	want := []string{"baru 2/3 3", "B sama 2/3 3", "a sama 2/3 3", "b sama 2/3 3", "lama 2/3 3"}
	for range 3 {
		wantList(t, "all", started(t, d, 1, ""), want...)
	}
	for limit := 1; limit <= 5; limit++ {
		wantList(t, fmt.Sprint("limit ", limit), started(t, d, 1, fmt.Sprint("?limit=", limit)), want[:limit]...)
	}

	for i := range 30 {
		list := addBooks(t, d, testBook{Title: "1", Series: fmt.Sprintf("Banyak %02d", i), SeriesIndex: 1}, testBook{Title: "2", Series: fmt.Sprintf("Banyak %02d", i)})
		setProgress(t, d, 1, list[0], "finished", testTime)
	}
	for params, n := range map[string]int{"": 12, "?limit=": 12, "?limit=24": 24} {
		if got := started(t, d, 1, params); len(got) != n {
			t.Errorf("%q: %d series, want %d", params, len(got), n)
		}
	}
	h := newHandler(d)
	for params, status := range map[string]int{"?limit=0": 422, "?limit=-1": 422, "?limit=25": 422, "?limit=99999999999999999999": 422, "?limit=x": 400, "?limit=%zz": 400} {
		if rec := get(t, h, 1, "/series/continue"+params); rec.Code != status {
			t.Errorf("%s: status %d, want %d", params, rec.Code, status)
		}
	}
	if rec := get(t, h, 0, "/series/continue"); rec.Code != 401 {
		t.Errorf("without login: status %d", rec.Code)
	}
}

// The two addresses in full: the next book is the card of the catalog.
func TestSeriesJSON(t *testing.T) {
	d := dbtest.New(t)
	h := newHandler(d)
	addUser(t, d, 1)
	if got := strings.TrimSpace(get(t, h, 1, "/series/continue").Body.String()); got != `{"items":[]}` {
		t.Errorf("nothing to go on with: %s", got)
	}
	addBooks(t, d, testBook{Title: "Satu", Series: "Seri", SeriesIndex: 1, CoverKey: "c", Authors: []string{"Zed", "Andi"}},
		testBook{Title: "Dua", Series: "Seri", SeriesIndex: 1.5, Authors: []string{"Zed"}, Tags: []string{"novel"}, CoverKey: "d"})
	setProgress(t, d, 1, 1, "finished", testTime)
	setProgress(t, d, 1, 2, "unread", testTime)

	want := `{"items":[{"name":"Seri","book_count":2,"finished_count":1,"first_books":[{"id":1,"title":"Satu","authors":["Zed","Andi"],"cover_url":"` + *CoverURL(1, "c") +
		`"},{"id":2,"title":"Dua","authors":["Zed"],"cover_url":"` + *CoverURL(2, "d") + `"}]}],"next_cursor":null}`
	if got := strings.TrimSpace(get(t, h, 1, "/series").Body.String()); got != want {
		t.Errorf("/series: %s\nwant %s", got, want)
	}
	card := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(get(t, h, 1, "/books?q=dua").Body.String()), `{"items":[`), `],"next_cursor":null}`)
	want = `{"items":[{"name":"Seri","book_count":2,"finished_count":1,"next_book":` + card + `}]}`
	if got := strings.TrimSpace(get(t, h, 1, "/series/continue").Body.String()); got != want || !strings.Contains(card, `"status":"unread"`) {
		t.Errorf("/series/continue: %s\nwant %s", got, want)
	}
}

// Books that a user does not see neither count nor show up, also when they have
// progress of a time when the book was public.
func TestSeriesWithPrivateBooks(t *testing.T) {
	d := dbtest.New(t)
	for id := range int64(4) {
		addUser(t, d, id+1)
	}
	exec(t, d, "UPDATE users SET role = 'admin' WHERE id = 3")
	const reader, uploader, admin, other = 1, 2, 3, 4
	add := func(series string, private int, titles ...string) []int64 {
		var books []testBook
		for i, title := range titles {
			books = append(books, testBook{Title: title, Series: series, SeriesIndex: i, CoverKey: "c"})
		}
		list := addBooks(t, d, books...)
		if private >= 0 {
			exec(t, d, "UPDATE books SET is_private = 1, uploaded_by = ? WHERE id = ?", uploader, list[private])
		}
		return list
	}
	progress := func(id int64, status string) {
		for _, user := range []int64{reader, uploader, admin} {
			setProgress(t, d, user, id, status, testTime)
		}
	}
	next := add("berikut", 1, "a", "rahasia", "c")
	progress(next[0], "finished")
	reading := add("dibaca", 1, "a", "rahasia", "c")
	progress(reading[0], "finished")
	progress(reading[1], "reading")
	last := add("sisa", 1, "a", "rahasia")
	progress(last[0], "finished")
	finished := add("tamat", 0, "rahasia", "b", "c")
	progress(finished[0], "finished")
	alone := add("sendiri", 0, "rahasia")
	progress(alone[0], "finished")

	wantList(t, "reader", started(t, d, reader, ""), "berikut 1/2 c", "dibaca 1/2 c")
	wantList(t, "reader", piles(t, d, reader, ""), "berikut 1/2 a c", "dibaca 1/2 a c", "sisa 1/1 a", "tamat 0/2 b c")
	wantList(t, "other", started(t, d, other, ""))
	wantList(t, "other", piles(t, d, other, ""), "berikut 0/2 a c", "dibaca 0/2 a c", "sisa 0/1 a", "tamat 0/2 b c")
	for _, user := range []int64{uploader, admin} {
		wantList(t, "sees all", started(t, d, user, ""), "berikut 1/3 rahasia", "sisa 1/2 rahasia", "tamat 1/3 b")
		wantList(t, "sees all", piles(t, d, user, ""), "berikut 1/3 a rahasia c", "dibaca 1/3 a rahasia c", "sendiri 1/1 rahasia", "sisa 1/2 a rahasia", "tamat 1/3 rahasia b c")
	}
}

// In random libraries, both addresses say what the web client works out itself
// (seriesProgress in web/src/features/catalog/series-progress.ts) from the books
// that listBooks gives it, in the order of D46.
func TestSeriesAgreeWithTheCatalog(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 9))
	numbers := []any{nil, nil, 0, 0.5, 1, 1, 1.5, 2, 2.5, 10}
	names := []string{"Seri", "seri", "SERI B", "Élan", "élan", "satu", "100% _", "a,\"b\"", strings.Repeat("😀", 199) + "a", strings.Repeat("😀", 199) + "b", ""}
	for round := range 8 {
		d := dbtest.New(t)
		h := newHandler(d)
		var books []testBook
		for range 70 {
			books = append(books, testBook{Title: []string{"a", "A", "b", "é", "10", "9"}[r.IntN(6)], Series: names[r.IntN(len(names))], SeriesIndex: numbers[r.IntN(len(numbers))]})
		}
		list := addBooks(t, d, books...)
		for user := range int64(3) {
			addUser(t, d, user+1)
		}
		exec(t, d, "UPDATE users SET role = 'admin' WHERE id = 3")
		for _, id := range list {
			if r.IntN(6) == 0 {
				exec(t, d, "UPDATE books SET is_private = 1, uploaded_by = 2 WHERE id = ?", id)
			}
			for user := range int64(3) {
				if status := []string{"finished", "finished", "unread", "", "reading"}[min(r.IntN(33)/8, 4)]; status != "" {
					setProgress(t, d, user+1, id, status, testTime)
					exec(t, d, "UPDATE reading_progress SET client_updated_at = ? WHERE user_id = ? AND book_id = ?", testTime.Add(time.Duration(r.IntN(9))*time.Hour), user+1, id)
				}
			}
		}
		for user := int64(1); user <= 3; user++ {
			type wanted struct {
				last time.Time
				name string
				text string
			}
			var continued []wanted
			var pile []string
			for _, name := range names[:len(names)-1] {
				inside := decode[page](t, get(t, h, user, "/books?sort=series&limit=100&series="+url.QueryEscape(name))).Items
				if len(inside) == 0 {
					continue
				}
				finished, reading, next, last := 0, false, "", time.Time{}
				titles := name + " "
				for i, b := range inside {
					switch {
					case b.Progress != nil && b.Progress.Status == "finished":
						finished++
						if b.Progress.ClientUpdatedAt.After(last) {
							last = b.Progress.ClientUpdatedAt
						}
					case next == "":
						next = fmt.Sprint(b.ID)
					}
					reading = reading || b.Progress != nil && b.Progress.Status == "reading"
					if i < 3 {
						titles += fmt.Sprint(b.ID, " ")
					}
				}
				count := fmt.Sprintf("%d/%d ", finished, len(inside))
				pile = append(pile, count+titles)
				if finished > 0 && next != "" && !reading {
					continued = append(continued, wanted{last, name, count + name + " " + next})
				}
			}
			slices.SortFunc(continued, func(a, b wanted) int { return cmp.Or(b.last.Compare(a.last), strings.Compare(a.name, b.name)) })
			var want, got, gotPile []string
			for _, w := range continued {
				want = append(want, w.text)
			}
			for _, s := range decode[startedSeries](t, get(t, h, user, "/series/continue?limit=24")).Items {
				got = append(got, fmt.Sprintf("%d/%d %s %d", s.FinishedCount, s.BookCount, s.Name, s.NextBook.ID))
			}
			wantList(t, fmt.Sprintf("round %d, user %d", round, user), got, want...)
			for _, s := range decode[SeriesPage](t, get(t, h, user, "/series?limit=100")).Items {
				text := fmt.Sprintf("%d/%d %s ", s.FinishedCount, s.BookCount, s.Name)
				for _, b := range s.FirstBooks {
					text += fmt.Sprint(b.ID, " ")
				}
				gotPile = append(gotPile, text)
			}
			slices.Sort(pile)
			slices.Sort(gotPile)
			wantList(t, fmt.Sprintf("round %d, user %d: piles", round, user), gotPile, pile...)
		}
	}
}
