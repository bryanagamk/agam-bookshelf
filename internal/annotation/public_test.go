package annotation

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

// decodeLog returns the lines logged so far and empties the log.
func (a *api) decodeLog() (lines []map[string]any) {
	a.Helper()
	for dec := json.NewDecoder(&a.log); dec.More(); {
		var line map[string]any
		if err := dec.Decode(&line); err != nil {
			a.Fatal(err)
		}
		lines = append(lines, line)
	}
	a.log.Reset()
	return lines
}

const (
	publicPath = "/books/1/annotations/public"
	emptyLayer = `{"book_id":1,"highlights":[],"page_notes":[]}`
)

func TestPublicAnnotations(t *testing.T) {
	a := newAPI(t)
	a.create(siti, "/highlights", newHighlight+`,"is_public":true}`)
	a.create(siti, "/notes", `{"book_id":1,"highlight_id":1,"body":"umum"}`)
	a.create(siti, "/notes", `{"book_id":1,"page":60,"body":"halaman","is_public":true}`)
	const owner = `"owner":{"id":2,"display_name":"Siti Rahma"}`
	times := fmt.Sprintf(`"created_at":%q,"updated_at":%q`, t0, t0)
	layer := `{"book_id":1,"highlights":[{"id":1,"book_id":1,"page":45,"color":"yellow","quote":"Ketergantungan kode",
		"rects":[[0.1,0.52,0.78,0.018],[0,0,1,1]],"is_public":true,` + owner + `,` + times + `,
		"note":{"id":1,"book_id":1,"highlight_id":1,"page":45,"body":"umum","is_public":true,` + times + `}}],
		"page_notes":[{"id":2,"book_id":1,"highlight_id":null,"page":60,"body":"halaman","is_public":true,` + owner + `,` + times + `}]}`
	a.want(200, "GET", publicPath, "", layer)

	// Private annotations, bookmarks, other books and the user's own annotations
	// change nothing in the layer, not even for an admin.
	before := a.do(admin, "GET", publicPath, "").Body.String()
	private := a.create(siti, "/highlights", newHighlight+`}`)
	a.create(siti, "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":"rahasia"}`, private))
	a.create(siti, "/notes", `{"book_id":1,"page":60,"body":"rahasia"}`)
	a.create(siti, "/bookmarks", `{"book_id":1,"page":60,"label":"rahasia"}`)
	a.create(siti, "/notes", `{"book_id":2,"page":60,"body":"buku lain","is_public":true}`)
	a.create(admin, "/notes", `{"book_id":1,"page":60,"body":"rahasia"}`)
	// The stored visibility of a note on a highlight has no meaning.
	a.write(func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE notes SET is_public = 1 WHERE highlight_id IS NOT NULL")
		return err
	})
	a.want(200, "GET", publicPath, "", layer)
	if after := a.do(admin, "GET", publicPath, "").Body.String(); after != before {
		t.Errorf("admin: got %s\nwant %s", after, before)
	}
	if rec := a.do(siti, "GET", publicPath, ""); strings.TrimSpace(rec.Body.String()) != emptyLayer {
		t.Errorf("the owner gets %s", rec.Body)
	}
	if rec := a.do(budi, "GET", publicPath, ""); rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("headers %v: the layer may be cached", rec.Header())
	}
}

func TestPublicOrder(t *testing.T) {
	a := newAPI(t)
	for i, page := range []int{30, 10, 20, 10} {
		user := siti + i%2 // siti and admin
		a.create(user, "/highlights", fmt.Sprintf(`{"book_id":1,"page":%d,"quote":"q","rects":[[0,0,1,1]],"is_public":true}`, page))
		a.create(user, "/notes", fmt.Sprintf(`{"book_id":1,"page":%d,"body":"b","is_public":true}`, page))
		a.now = a.now.Add(-time.Minute) // later ids are older
	}
	var got publicAnnotations
	if err := json.Unmarshal(a.do(budi, "GET", publicPath, "").Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	var highlights, notes []string
	for _, h := range got.Highlights {
		highlights = append(highlights, fmt.Sprint(h.ID, " ", h.Owner.DisplayName))
	}
	for _, n := range got.PageNotes {
		notes = append(notes, fmt.Sprint(n.ID, " ", n.Owner.DisplayName))
	}
	want := []string{"4 Admin", "2 Admin", "3 Siti Rahma", "1 Siti Rahma"}
	if !reflect.DeepEqual(highlights, want) || !reflect.DeepEqual(notes, want) {
		t.Errorf("highlights %q, notes %q, want %q", highlights, notes, want)
	}
}

// What an owner withdraws is gone with the next request. A request that is
// running sees everything as it was at its start, and nothing written later.
func TestWithdrawnWhileReading(t *testing.T) {
	a := newAPI(t)
	a.create(siti, "/highlights", newHighlight+`,"is_public":true}`)
	a.create(siti, "/notes", `{"book_id":1,"highlight_id":1,"body":"umum"}`)
	a.create(siti, "/notes", `{"book_id":1,"page":60,"body":"umum","is_public":true}`)
	layer := a.do(budi, "GET", publicPath, "").Body.String()
	mine := a.do(siti, "GET", "/books/1/annotations", "").Body.String()
	if strings.Count(layer, `"umum"`) != 2 || strings.Count(mine, `"umum"`) != 2 {
		t.Fatalf("layer %s, own %s", layer, mine)
	}
	set := func(public bool, body string) {
		t.Helper()
		for path, change := range map[string]string{
			"/highlights/1": fmt.Sprintf(`{"is_public":%v}`, public),
			"/notes/1":      fmt.Sprintf(`{"body":%q}`, body),
			"/notes/2":      fmt.Sprintf(`{"body":%q,"is_public":%v}`, body, public),
		} {
			if rec := a.do(siti, "PATCH", path, change); rec.Code != 200 {
				t.Fatalf("%s: %d %s", path, rec.Code, rec.Body)
			}
		}
	}
	for _, tt := range []struct {
		user         int
		path, before string
	}{{budi, publicPath, layer}, {siti, "/books/1/annotations", mine}} {
		ran := false
		a.meanwhile = func() {
			ran = true
			set(false, "rahasia")
		}
		if rec := a.do(tt.user, "GET", tt.path, ""); rec.Body.String() != tt.before || !ran {
			t.Errorf("%s, changed meanwhile (%v):\n got %s\nwant %s", tt.path, ran, rec.Body, tt.before)
		}
		a.want(200, "GET", publicPath, "", emptyLayer)
		set(true, "umum")
	}
	if got := a.do(budi, "GET", publicPath, "").Body.String(); got != layer {
		t.Errorf("public again: %s, want %s", got, layer)
	}
}

func TestModeration(t *testing.T) {
	a := newAPI(t)
	private := a.create(siti, "/highlights", newHighlight+`}`)
	privateHN := a.create(siti, "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":"rahasia"}`, private))
	privateNote := a.create(siti, "/notes", `{"book_id":1,"page":1,"body":"rahasia"}`)
	bookmark := a.create(siti, "/bookmarks", `{"book_id":1,"page":1}`)
	public := a.create(siti, "/highlights", newHighlight+`,"is_public":true}`)
	publicHN := a.create(siti, "/notes", fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":"umum"}`, public))
	publicNote := a.create(siti, "/notes", `{"book_id":1,"page":1,"body":"umum","is_public":true}`)
	own := a.create(admin, "/notes", `{"book_id":1,"page":1,"body":"umum"}`)
	const missing = 9999

	// Private ones look like missing ones, and an admin cannot edit or attach.
	for _, tt := range []struct {
		method, path string
		id           int64
		body         string
		status       int
	}{
		{"DELETE", "/highlights/%d", private, "", 404},
		{"DELETE", "/notes/%d", privateHN, "", 404},
		{"DELETE", "/notes/%d", privateNote, "", 404},
		{"DELETE", "/notes/%d", missing, "", 404},
		{"DELETE", "/bookmarks/%d", bookmark, "", 404},
		{"PATCH", "/highlights/%d", private, `{"is_public":true}`, 404},
		{"PATCH", "/highlights/%d", public, `{"is_public":false}`, 403},
		{"PATCH", "/notes/%d", publicNote, `{"body":"x"}`, 403},
		{"PATCH", "/notes/%d", publicHN, `{"body":"x"}`, 403},
		{"GET", "/highlights/%d", public, "", 404},
		{"GET", "/notes/%d", publicNote, "", 404},
		{"POST", "/notes", public, fmt.Sprintf(`{"book_id":1,"highlight_id":%d,"body":"x"}`, public), 403},
	} {
		path := tt.path
		if strings.Contains(path, "%") {
			path = fmt.Sprintf(path, tt.id)
		}
		rec := a.do(admin, tt.method, path, tt.body)
		if rec.Code != tt.status || tt.status == 404 && strings.TrimSpace(rec.Body.String()) != notFound {
			t.Errorf("%s %s: %d %s, want %d", tt.method, path, rec.Code, rec.Body, tt.status)
		}
	}
	// A reader may not moderate.
	for _, path := range []string{fmt.Sprintf("/highlights/%d", public), fmt.Sprintf("/notes/%d", publicHN), fmt.Sprintf("/notes/%d", publicNote)} {
		if rec := a.do(budi, "DELETE", path, ""); rec.Code != 403 {
			t.Errorf("reader: DELETE %s: %d", path, rec.Code)
		}
	}
	if lines := a.decodeLog(); len(lines) != 0 {
		t.Errorf("logged although nothing was deleted: %v", lines)
	}

	// Deleting your own annotation is not moderation.
	if rec := a.do(admin, "DELETE", fmt.Sprintf("/notes/%d", own), ""); rec.Code != 204 {
		t.Errorf("own note: %d", rec.Code)
	}
	if lines := a.decodeLog(); len(lines) != 0 {
		t.Errorf("own note: logged %v", lines)
	}
	for _, tt := range []struct {
		path, action string
		id           int64
	}{{"/notes", "delete_note", publicHN}, {"/highlights", "delete_highlight", public}, {"/notes", "delete_note", publicNote}} {
		if rec := a.do(admin, "DELETE", fmt.Sprintf("%s/%d", tt.path, tt.id), ""); rec.Code != 204 || rec.Body.Len() != 0 {
			t.Errorf("DELETE %s/%d: %d %s", tt.path, tt.id, rec.Code, rec.Body)
		}
		if tt.id == publicHN && tt.path == "/notes" && a.count("SELECT count(*) FROM highlights WHERE id = ?", public) != 1 {
			t.Error("the highlight went with its note")
		}
		lines := a.decodeLog()
		if len(lines) != 1 {
			t.Fatalf("%s: logged %v", tt.action, lines)
		}
		delete(lines[0], "time")
		if want := (map[string]any{
			"level": "INFO", "msg": "audit", "action": tt.action, "actor_id": 3.0, "owner_id": 2.0, "book_id": 1.0, "annotation_id": float64(tt.id),
		}); !reflect.DeepEqual(lines[0], want) {
			t.Errorf("logged %v, want %v", lines[0], want)
		}
	}
	a.want(200, "GET", publicPath, "", emptyLayer)
	if n := a.count("SELECT (SELECT count(*) FROM highlights) + (SELECT count(*) FROM notes) + (SELECT count(*) FROM bookmarks)"); n != 4 {
		t.Errorf("%d private annotations left, want 4", n)
	}
}

// An annotation that is withdrawn just before the admin deletes it stays.
func TestModerationOfWithdrawn(t *testing.T) {
	a := newAPI(t)
	id := a.create(siti, "/highlights", newHighlight+`,"is_public":true}`)
	a.do(siti, "PATCH", fmt.Sprintf("/highlights/%d", id), `{"is_public":false}`)
	if rec := a.do(admin, "DELETE", fmt.Sprintf("/highlights/%d", id), ""); rec.Code != 404 || a.count("SELECT count(*) FROM highlights") != 1 {
		t.Errorf("status %d", rec.Code)
	}
}

// An admin who loses the role after the request was authenticated is a reader.
func TestModerationByFormerAdmin(t *testing.T) {
	a := newAPI(t)
	a.create(siti, "/highlights", newHighlight+`,"is_public":true}`)
	a.create(siti, "/notes", `{"book_id":1,"page":1,"body":"umum","is_public":true}`)
	a.exec("UPDATE users SET role = 'reader' WHERE id = 3")
	for _, path := range []string{"/highlights/1", "/notes/1"} {
		if rec := a.do(admin, "DELETE", path, ""); rec.Code != 403 {
			t.Errorf("%s: %d %s, want 403", path, rec.Code, rec.Body)
		}
	}
	if n := a.total(); n != 2 || len(a.decodeLog()) != 0 {
		t.Errorf("%d annotations left, want 2 and no audit line", n)
	}
}
