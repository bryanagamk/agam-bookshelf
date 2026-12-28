package catalog

import (
	"fmt"
	"net/http"
	"slices"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

func TestOwnUploads(t *testing.T) {
	d, list := tiedLibrary(t)
	addUser(t, d, 3)
	h := newHandler(d)
	// A third each: of user 1, of user 2, and of nobody. Some of all three are private.
	exec(t, d, "UPDATE books SET uploaded_by = nullif(id % 3, 0), is_private = id % 4 = 0")
	own := map[int64][]int64{}
	for _, id := range list {
		own[id%3] = append(own[id%3], id)
	}
	for _, target := range sortTargets {
		target += "&uploaded_by_me=true"
		whole := decode[page](t, get(t, h, 1, target+"&limit=100")).Items
		if got := slices.Sorted(slices.Values(ids(whole))); !slices.Equal(got, own[1]) {
			t.Errorf("%s: %v, want %v", target, got, own[1])
		}
		for _, limit := range []int{1, 7, 20} {
			wantIDs(t, fmt.Sprintf("%s in pages of %d", target, limit), ids(pages(t, h, target, limit)), ids(whole)...)
		}
		if got := slices.Sorted(slices.Values(ids(decode[page](t, get(t, h, 2, target+"&limit=100")).Items))); !slices.Equal(got, own[2]) {
			t.Errorf("%s for user 2: %v, want %v", target, got, own[2])
		}
		if got := decode[page](t, get(t, h, 3, target)).Items; len(got) != 0 {
			t.Errorf("%s: %d books for a user without uploads", target, len(got))
		}
		// A cursor belongs to the list of one user.
		next := decode[page](t, get(t, h, 1, target+"&limit=1")).next()
		for user, other := range map[int64]string{1: "/books?limit=1", 2: target + "&limit=1"} {
			if rec := get(t, h, user, other+"&cursor="+next); rec.Code != http.StatusBadRequest {
				t.Errorf("cursor of %s for user %d in %s: status %d", target, user, other, rec.Code)
			}
		}
	}

	private := 0
	for _, b := range decode[page](t, get(t, h, 1, "/books?uploaded_by_me=true&limit=100")).Items {
		if b.IsPrivate {
			private++
		}
	}
	if private == 0 || private == len(own[1]) {
		t.Errorf("%d of %d uploads are marked as private", private, len(own[1]))
	}
	dbtest.CheckFTS(t, d)
}

func TestOwnUploadsParameter(t *testing.T) {
	d, list := tiedLibrary(t)
	h := newHandler(d)
	exec(t, d, "UPDATE books SET uploaded_by = 2 WHERE id = ?", list[0])
	count := func(target string) int { return len(decode[page](t, get(t, h, 1, target+"&limit=100")).Items) }
	// Nobody can ask for the uploads of somebody else.
	for _, target := range []string{"/books?uploaded_by_me=false", "/books?uploaded_by=2", "/books?uploaded_by=2&uploaded_by_me=false"} {
		if n := count(target); n != len(list) {
			t.Errorf("%s: %d books", target, n)
		}
	}
	if n := count("/books?uploaded_by_me=true&uploaded_by=2&user_id=2"); n != 0 {
		t.Errorf("%d books of somebody else", n)
	}
	for _, value := range []string{"", "2", "TRUE"} {
		if rec := get(t, h, 1, "/books?uploaded_by_me="+value); rec.Code != http.StatusUnprocessableEntity {
			t.Errorf("uploaded_by_me=%s: status %d", value, rec.Code)
		}
	}
}
