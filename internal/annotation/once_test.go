package annotation

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

const (
	key1 = "k1-0123456789_abcDEF"
	gone = `{"error":{"code":"not_found","message":"Anotasi ini sudah dihapus."}}`
)

// doOnce sends a creation with idempotency keys, usually one.
func (a *api) doOnce(user int, path, body string, keys ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	r.Header.Set("Test-User", fmt.Sprint(user))
	r.Header.Set("Content-Type", "application/json")
	for _, key := range keys {
		r.Header.Add(keyHeader, key)
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

func (a *api) wantOnce(user int, path, body, key string, status int, want string) string {
	a.Helper()
	rec := a.doOnce(user, path, body, key)
	got := strings.TrimSpace(rec.Body.String())
	if rec.Code != status || want != "" && got != want {
		a.Errorf("POST %s %s with %s:\n got %d %s\nwant %d %s", path, body, key, rec.Code, got, status, want)
	}
	return got
}

// stored also counts the notes of highlights.
func (a *api) stored() int {
	a.Helper()
	return a.count("SELECT (SELECT count(*) FROM bookmarks) + (SELECT count(*) FROM highlights) + (SELECT count(*) FROM notes)")
}

// Every way to create something, with another body and a change for later.
var creations = []struct {
	name, path, body, other, change string
}{
	{"highlight", "/highlights", newHighlight + `}`, `{"book_id":2,"page":3,"quote":"lain","color":"red","is_public":true,"rects":[[0,0,1,1]]}`, `{"color":"blue","is_public":true}`},
	{"page note", "/notes", `{"book_id":1,"page":4,"body":"satu"}`, `{"book_id":1,"page":999,"body":"dua","is_public":true}`, `{"body":"diubah"}`},
	{"note of a highlight", "/notes", `{"book_id":1,"highlight_id":1,"body":"satu"}`, `{"book_id":1,"highlight_id":1,"body":"dua"}`, `{"body":"diubah"}`},
	{"bookmark", "/bookmarks", `{"book_id":1,"page":5,"label":"lama"}`, `{"book_id":1,"page":6,"label":"lain"}`, `{"label":"baru"}`},
}

func TestSentAgain(t *testing.T) {
	for _, tt := range creations {
		t.Run(tt.name, func(t *testing.T) {
			a := newAPI(t)
			first := a.create(budi, "/highlights", newHighlight+`}`)
			before := a.stored()
			created := a.wantOnce(budi, tt.path, tt.body, key1, 201, "")
			a.wantOnce(budi, tt.path, tt.body, key1, 200, created)

			// As it is now, whatever the request says.
			id := decode[struct{ ID int64 }](t, []byte(created)).ID
			item := fmt.Sprintf("%s/%d", tt.path, id)
			changed := strings.TrimSpace(a.do(budi, "PATCH", item, tt.change).Body.String())
			if changed == created {
				t.Fatalf("PATCH changed nothing: %s", changed)
			}
			a.wantOnce(budi, tt.path, tt.body, key1, 200, changed)
			a.wantOnce(budi, tt.path, tt.other, key1, 200, changed)
			if n := a.stored(); n != before+1 {
				t.Errorf("%d annotations, want %d", n, before+1)
			}

			// Deleted, also when it went with its highlight.
			if strings.HasPrefix(tt.name, "note of") {
				item = fmt.Sprintf("/highlights/%d", first)
				before--
			}
			a.want(204, "DELETE", item, "", "")
			for range 2 {
				a.wantOnce(budi, tt.path, tt.body, key1, 410, gone)
			}
			if n := a.stored(); n != before {
				t.Errorf("%d annotations after deleting, want %d", n, before)
			}
		})
	}
}

// The same content with other keys, or without one, is something new.
func TestSameContentTwice(t *testing.T) {
	a := newAPI(t)
	for _, tt := range creations[:2] {
		before := a.stored()
		a.wantOnce(budi, tt.path, tt.body, key1+tt.name[:1], 201, "")
		a.wantOnce(budi, tt.path, tt.body, "another_key"+tt.name[:1], 201, "")
		a.create(budi, tt.path, tt.body)
		a.create(budi, tt.path, tt.body)
		if n := a.stored(); n != before+4 {
			t.Errorf("%s: %d new ones, want 4", tt.name, n-before)
		}
	}
	if n := a.count("SELECT count(*) FROM annotation_keys"); n != 4 {
		t.Errorf("%d keys, want 4", n)
	}
}

func TestBookmarkWithNewKey(t *testing.T) {
	a := newAPI(t)
	id := a.create(budi, "/bookmarks", `{"book_id":1,"page":5,"label":"lama"}`)
	// As without a key: the label of the one that is there changes. From then on
	// the key is known.
	const body = `{"book_id":1,"page":5,"label":"baru"}`
	saved := a.wantOnce(budi, "/bookmarks", body, key1, 200, "")
	if !strings.Contains(saved, `"baru"`) {
		t.Errorf("label not changed: %s", saved)
	}
	a.want(204, "DELETE", fmt.Sprintf("/bookmarks/%d", id), "", "")
	a.wantOnce(budi, "/bookmarks", body, key1, 410, gone)
	// The late request does not touch the one that was set again either.
	a.create(budi, "/bookmarks", `{"book_id":1,"page":5,"label":"terbaru"}`)
	a.wantOnce(budi, "/bookmarks", body, key1, 410, gone)
	if n := a.count("SELECT count(*) FROM bookmarks WHERE label = 'terbaru'"); n != 1 {
		t.Error("the new bookmark was changed")
	}
}

func TestKeyOfFailedCreation(t *testing.T) {
	a := newAPI(t)
	a.wantOnce(budi, "/notes", `{"book_id":1,"page":433,"body":"x"}`, key1, 422, "")
	a.wantOnce(budi, "/notes", `{"book_id":9,"page":1,"body":"x"}`, key1, 404, notFound)
	a.wantOnce(budi, "/notes", `{"book_id":1,"highlight_id":7,"body":"x"}`, key1, 404, notFound)
	a.wantOnce(budi, "/notes", `{"book_id":1,"page":1,"body":"x"}`, key1, 201, "")
}

func TestInvalidKey(t *testing.T) {
	a := newAPI(t)
	const body = `{"book_id":1,"page":1,"body":"x"}`
	for _, keys := range [][]string{{""}, {"seven77"}, {strings.Repeat("a", 65)}, {"with space"}, {"with.dots"}, {"kunci-é-kunci"}, {key1 + "\n"}, {key1, "another_key"}} {
		rec := a.doOnce(budi, "/notes", body, keys...)
		if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"fields":{"Idempotency-Key":`) {
			t.Errorf("%q: %d %s, want 422", keys, rec.Code, rec.Body)
		}
	}
	for _, key := range []string{"12345678", strings.Repeat("-", 64)} {
		a.wantOnce(budi, "/notes", body, key, 201, "")
	}
	a.wantOnce(budi, "/bookmarks", `{"book_id":1,"page":1}`, "12345678", 422,
		`{"error":{"code":"validation_failed","message":"Beberapa field tidak valid.","details":{"fields":{"Idempotency-Key":"sudah dipakai untuk jenis anotasi lain"}}}}`)
	if n := a.stored(); n != 2 {
		t.Errorf("%d annotations, want 2", n)
	}
}

// The web client asks in this way whether the server knows keys, because an older
// one would create something again. So both problems must be reported.
func TestAskForKeys(t *testing.T) {
	a := newAPI(t)
	got := decode[struct {
		Error struct {
			Details struct{ Fields map[string]string }
		}
	}](t, []byte(a.wantOnce(budi, "/bookmarks", `{"book_id":1,"page":0}`, "-", 422, ""))).Error.Details.Fields
	if got["page"] == "" || got[keyHeader] == "" || a.stored() != 0 {
		t.Errorf("fields %v, %d annotations", got, a.stored())
	}
}

// The web client withdraws what was sent but never confirmed: it uses the key for
// something empty and private, and deletes that.
func TestLateRequestAfterItsKeyWasUsedUp(t *testing.T) {
	const (
		emptyNote      = `{"book_id":1,"page":1,"body":"-","is_public":false}`
		emptyHighlight = `{"book_id":1,"page":1,"quote":"-","color":"yellow","rects":[[0,0,0.01,0.01]],"is_public":false}`
	)
	for _, tt := range creations {
		path, body, status := "/notes", emptyNote, 410
		if tt.path == "/highlights" {
			path, body = tt.path, emptyHighlight
		}
		if tt.path == "/bookmarks" {
			status = 422 // of another kind, also when the note is gone
		}
		t.Run(tt.name, func(t *testing.T) {
			a := newAPI(t)
			a.create(budi, "/highlights", newHighlight+`}`)
			before := a.stored()
			id := decode[struct{ ID int64 }](t, []byte(a.wantOnce(budi, path, body, key1, 201, ""))).ID
			a.wantOnce(budi, tt.path, tt.body, key1, map[int]int{410: 200, 422: 422}[status], "")
			a.want(204, "DELETE", fmt.Sprintf("%s/%d", path, id), "", "")
			a.wantOnce(budi, tt.path, tt.body, key1, status, "")
			if n := a.stored(); n != before {
				t.Errorf("%d annotations, want %d", n, before)
			}
		})
	}
}

// A key says nothing to other users, not even that it exists.
func TestKeyOfAnotherUser(t *testing.T) {
	a := newAPI(t)
	a.create(siti, "/highlights", newHighlight+`}`)
	for _, tt := range creations {
		if tt.name == "note of a highlight" {
			continue // of siti: 404 with every key
		}
		key := "key-of-siti-" + tt.name[:1]
		theirs := a.wantOnce(siti, tt.path, tt.body, key, 201, "")
		id := decode[struct{ ID int64 }](t, []byte(theirs)).ID
		for _, deleted := range []bool{false, true} {
			user := budi
			if deleted {
				a.do(siti, "DELETE", fmt.Sprintf("%s/%d", tt.path, id), "")
				user = admin
			}
			mine := a.wantOnce(user, tt.path, tt.body, key, 201, "")
			if decode[struct{ ID int64 }](t, []byte(mine)).ID == id {
				t.Errorf("%s: user %d got that of siti", tt.name, user)
			}
		}
	}
}

// A book that the user cannot see any more answers the same for every key, and
// an annotation in it the same as a deleted one.
func TestKeyAndBookThatIsGone(t *testing.T) {
	a := newAPI(t)
	note := func(book int) string { return fmt.Sprintf(`{"book_id":%d,"page":1,"body":"x"}`, book) }
	a.wantOnce(budi, "/notes", note(2), key1, 201, "")
	a.wantOnce(budi, "/notes", note(2), "deleted-before", 201, "")
	a.want(204, "DELETE", "/notes/2", "", "")
	a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteBook(ctx, tx, 2) })
	for _, key := range []string{key1, "deleted-before", "never-used"} {
		a.wantOnce(budi, "/notes", note(2), key, 404, notFound)
	}
	for _, key := range []string{key1, "deleted-before"} {
		a.wantOnce(budi, "/notes", note(1), key, 410, gone)
	}
}

// A private book is, for outsiders, as if it did not exist (PRD D48), also for the
// keys they have used in it. When they see it again, the keys still count.
func TestKeyOfPrivateBook(t *testing.T) {
	hide := func(a *api, private int) {
		a.write(func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "UPDATE books SET is_private = ?, uploaded_by = ? WHERE id = 1", private, siti)
			return err
		})
	}
	const missing = `{"book_id":999,"page":1,"body":"x"}`
	for _, tt := range creations {
		t.Run(tt.name, func(t *testing.T) {
			a := newAPI(t)
			a.create(budi, "/highlights", newHighlight+`}`)
			created := a.wantOnce(budi, tt.path, tt.body, "deleted-before", 201, "")
			a.want(204, "DELETE", fmt.Sprintf("%s/%d", tt.path, decode[struct{ ID int64 }](t, []byte(created)).ID), "", "")
			created = a.wantOnce(budi, tt.path, tt.body, key1, 201, "")
			before := a.stored()

			hide(a, 1)
			for _, key := range []string{key1, "deleted-before", "never-used"} {
				a.wantOnce(budi, tt.path, tt.body, key, 404, notFound)
				a.wantOnce(budi, "/notes", missing, key, 404, notFound)
			}
			// With another book the answer does not tell whether the annotation is there.
			other := strings.Replace(tt.body, `"book_id":1`, `"book_id":2`, 1)
			for _, key := range []string{key1, "deleted-before"} {
				a.wantOnce(budi, tt.path, other, key, 410, gone)
			}
			hide(a, 0)
			a.wantOnce(budi, tt.path, tt.body, key1, 200, created)
			a.wantOnce(budi, tt.path, tt.body, "deleted-before", 410, gone)
			if n := a.stored(); n != before {
				t.Errorf("%d annotations, want %d", n, before)
			}
		})
	}
}

func TestKeysGoWithTheirUser(t *testing.T) {
	a := newAPI(t)
	a.wantOnce(budi, "/notes", creations[1].body, key1, 201, "")
	a.wantOnce(siti, "/notes", creations[1].body, key1, 201, "")
	a.write(func(ctx context.Context, tx *sql.Tx) error { return db.DeleteUser(ctx, tx, budi) })
	if n := a.count("SELECT sum(user_id) FROM annotation_keys"); n != siti {
		t.Errorf("keys left of users %d, want only of %d", n, siti)
	}
}

func TestParallelWithOneKey(t *testing.T) {
	for _, tt := range creations {
		t.Run(tt.name, func(t *testing.T) {
			a := newAPI(t)
			a.create(budi, "/highlights", newHighlight+`}`)
			before := a.stored()
			var mu sync.Mutex
			codes := map[int]int{}
			var wg sync.WaitGroup
			for range 10 {
				wg.Go(func() {
					rec := a.doOnce(budi, tt.path, tt.body, key1)
					mu.Lock()
					defer mu.Unlock()
					codes[rec.Code]++
				})
			}
			wg.Wait()
			if want := map[int]int{201: 1, 200: 9}; !reflect.DeepEqual(codes, want) || a.stored() != before+1 {
				t.Errorf("status codes %v, want %v; %d new", codes, want, a.stored()-before)
			}
		})
	}
}

// Without its key an annotation is not stored either.
func TestKeyIsStoredWithTheAnnotation(t *testing.T) {
	a := newAPI(t)
	a.create(budi, "/highlights", newHighlight+`}`)
	a.exec("CREATE TRIGGER fail BEFORE INSERT ON annotation_keys BEGIN SELECT raise(ABORT, 'no'); END")
	before := a.stored()
	for _, tt := range creations {
		a.wantOnce(budi, tt.path, tt.body, key1, 500, "")
	}
	if n := a.stored(); n != before {
		t.Errorf("%d annotations stored without a key", n-before)
	}
}
