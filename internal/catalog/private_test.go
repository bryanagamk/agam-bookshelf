package catalog

import (
	"cmp"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// All other checks of what others see of private books are in
// TestPrivateBooksPerOperation of internal/server.
func TestPagesWithPrivateBooks(t *testing.T) {
	d, list := tiedLibrary(t)
	h := newHandler(d)
	exec(t, d, "UPDATE books SET is_private = 1, uploaded_by = 2 WHERE id % 4 = 0")
	var public []int64
	for _, id := range list {
		if id%4 != 0 {
			public = append(public, id)
		}
	}
	for _, target := range sortTargets {
		for _, limit := range []int{1, 7, 45} {
			got := ids(pages(t, h, target, limit))
			if slices.Sort(got); !slices.Equal(got, public) {
				t.Errorf("%s in pages of %d: %v, want %v", target, limit, got, public)
			}
		}
		if got := decode[page](t, get(t, h, 2, target+"&limit=100")).Items; len(got) != len(list) {
			t.Errorf("%s: the uploader sees %d books", target, len(got))
		}
	}
	dbtest.CheckFTS(t, d)
}

// The order of a user's own books must not tell which words are in the private books
// of others, nor how long these are. The two decoys are how it did, when it depended on
// how rare a word is: "acuan acuan kunci" came before "acuan kunci kunci", or not.
func TestOrderDoesNotDependOnPrivateBooks(t *testing.T) {
	fill := []func(*testBook, string){
		func(b *testBook, s string) { b.Title = s },
		func(b *testBook, s string) { b.Description = s },
		func(b *testBook, s string) { b.Authors = []string{s} },
		func(b *testBook, s string) { b.Tags = []string{s} },
		func(b *testBook, s string) { b.Series = s },
	}
	columns := []string{"title", "description", "authors", "tags", "series"}
	for i, decoys := range columns {
		t.Run(decoys, func(t *testing.T) {
			d := dbtest.New(t)
			h := newHandler(d)
			books := make([]testBook, 20)
			for n := range books {
				books[n] = testBook{Title: fmt.Sprintf("Buku nomor %d", n), Description: strings.Repeat("isi ", n)}
			}
			for n, text := range []string{"acuan acuan kunci sela", "acuan kunci kunci", "acuan kunci sela sela sela sela", "kunci acuan acuan acuan"} {
				books[4*n].Title = "Umpan"
				fill[i](&books[4*n], text)
			}
			addBooks(t, d, books...)
			orders := func() (all [][]int64) {
				for _, q := range []string{"acuan kunci", "kunci acuan", "a k", "acuan", "kunci", "buku isi"} {
					whole := search(t, h, "q", q, "limit", "100")
					if len(whole) < 4 {
						t.Fatalf("q=%s finds only %v", q, whole)
					}
					all = append(all, whole, ids(pages(t, h, "/books?"+query("q", q), 2)))
				}
				return all
			}
			before := orders()
			for j, column := range columns {
				for _, text := range []string{"kunci", "acuan", "kunci " + strings.Repeat("panjang ", 300), strings.Repeat("kunci ", 50)} {
					secret := testBook{Title: "Rahasia"}
					fill[j](&secret, text)
					hidden := addBooks(t, d, slices.Repeat([]testBook{secret}, 5)...)
					exec(t, d, "UPDATE books SET is_private = 1, uploaded_by = NULL WHERE id >= ?", hidden[0])
					if after := orders(); !slices.EqualFunc(after, before, slices.Equal) {
						t.Errorf("with %.12q in the %s of private books: %v, without %v", text, column, after, before)
					}
					err := d.Write(t.Context(), func(tx *sql.Tx) (err error) {
						for _, id := range hidden {
							err = cmp.Or(err, db.DeleteBook(t.Context(), tx, id))
						}
						return err
					})
					if err != nil {
						t.Fatal(err)
					}
				}
			}
			dbtest.CheckFTS(t, d)
		})
	}
}

// A cursor by relevance names books. A forged one must not tell whether a private
// book matches: it works as if the book was deleted.
func TestForgedCursorWithPrivateBook(t *testing.T) {
	d, list := tiedLibrary(t)
	h := newHandler(d)
	hidden := list[30]
	fp := Query{}.fingerprint(SortRelevance, true, matchQuery("kata"))
	request := func(id int64) []int64 {
		key := fmt.Sprintf(`{"n":0,"a":[{"i":%d,"u":"2026-01-01 00:00:04"}]}`, id)
		return ids(decode[page](t, get(t, h, 1, "/books?"+query("q", "kata", "limit", "100", "cursor", cursor{key, 1}.encode(fp)))).Items)
	}
	if n := len(request(hidden)); n == 0 || n >= 60 {
		t.Fatalf("the anchor has no effect: %d books", n)
	}
	exec(t, d, "UPDATE books SET is_private = 1 WHERE id = ?", hidden)
	if got, want := request(hidden), request(9999); len(got) != 59 || !slices.Equal(got, want) {
		t.Errorf("got %v, without such a book %v", got, want)
	}
	dbtest.CheckFTS(t, d)
}

// Without any book that still is as it was, paging goes on by number.
func TestRelevanceCursorWithoutAnchors(t *testing.T) {
	d, _ := tiedLibrary(t)
	h := newHandler(d)
	whole := ids(decode[page](t, get(t, h, 1, "/books?q=kata&limit=100")).Items)
	first := decode[page](t, get(t, h, 1, "/books?q=kata&limit=20"))
	exec(t, d, "UPDATE books SET updated_at = '2026-02-02 00:00:00'")
	next := decode[page](t, get(t, h, 1, "/books?q=kata&limit=100&cursor="+first.next()))
	wantIDs(t, "the next page", ids(next.Items), whole[20:]...)
	dbtest.CheckFTS(t, d)
}
