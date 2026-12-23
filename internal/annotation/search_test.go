package annotation

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
)

// find returns the page of a search as a list like "h3 n1".
func (a *api) find(user int, query string) (ids []string, next string) {
	a.Helper()
	rec := a.do(user, "GET", "/annotations?"+query, "")
	if rec.Code != 200 {
		a.Fatalf("%s: %d %s", query, rec.Code, rec.Body)
	}
	page := decode[searchPage](a.T, rec.Body.Bytes())
	if page.Items == nil {
		a.Errorf("%s: items is null", query)
	}
	for _, item := range page.Items {
		switch {
		case item.Type == typeHighlight && item.Highlight != nil && item.Note == nil && item.Book.ID == item.Highlight.BookID:
			ids = append(ids, fmt.Sprint("h", item.Highlight.ID))
		case item.Type == typePageNote && item.Note != nil && item.Highlight == nil && item.Book.ID == item.Note.BookID:
			ids = append(ids, fmt.Sprint("n", item.Note.ID))
		default:
			a.Errorf("%s: item %+v", query, item)
		}
	}
	if page.NextCursor != nil {
		next = *page.NextCursor
	}
	return ids, next
}

func (a *api) wantFound(user int, query, want string) {
	a.Helper()
	if ids, _ := a.find(user, query); strings.Join(ids, " ") != want {
		a.Errorf("user %d, %s: got %v, want %s", user, query, ids, want)
	}
}

// addHL and addNote return nothing: the ids count up from 1.
func (a *api) addHL(user, book int, color, quote, note string) {
	a.Helper()
	id := a.create(user, "/highlights", fmt.Sprintf(`{"book_id":%d,"page":1,"color":%q,"quote":%q,"rects":[[0,0,1,1]]}`, book, color, quote))
	if note != "" {
		a.create(user, "/notes", fmt.Sprintf(`{"book_id":%d,"highlight_id":%d,"body":%q}`, book, id, note))
	}
}

func (a *api) addNote(user, book int, body string) {
	a.Helper()
	a.create(user, "/notes", fmt.Sprintf(`{"book_id":%d,"page":1,"body":%q}`, book, body))
}

func TestSearch(t *testing.T) {
	a := newAPI(t)
	tick := func() { a.now = a.now.Add(time.Minute) }
	a.addHL(budi, 1, "yellow", "Arsitektur yang baik", "Bandingkan bab lima") // h1, n1
	tick()
	a.addNote(budi, 1, "Catatan arsitektur") // n2
	tick()
	a.addHL(budi, 2, "green", "Ketergantungan kode", "") // h2
	tick()
	a.addHL(budi, 2, "yellow", "Kode bersih", "élan arsitektur") // h3, n3
	tick()
	a.addHL(siti, 1, "yellow", "Arsitektur rahasia", "arsitektur rahasia") // h4, n4
	a.addNote(siti, 1, "arsitektur rahasia")                               // n5
	a.create(siti, "/notes", `{"book_id":1,"page":1,"body":"arsitektur umum","is_public":true}`)
	a.create(budi, "/bookmarks", `{"book_id":1,"page":1,"label":"arsitektur"}`)

	for query, want := range map[string]string{
		"":                               "h3 h2 n2 h1",
		"q=%20%09":                       "h3 h2 n2 h1",
		"book=1":                         "n2 h1",
		"book=99":                        "",
		"color=yellow":                   "h3 h1",
		"type=highlight":                 "h3 h2 h1",
		"type=note":                      "h3 n2 h1",
		"type=page_note":                 "n2",
		"type=page_note&color=yellow":    "",
		"type=note&color=yellow&book=2":  "h3",
		"q=kode":                         "h3 h2",
		"q=lima":                         "h1", // only in the note of a highlight
		"q=elan":                         "h3",
		"q=ARSI":                         "h1 n2 h3",
		"q=arsi&type=highlight":          "h1 h3",
		"q=arsi&type=note":               "h1 n2 h3",
		"q=arsi&type=page_note":          "n2",
		"q=arsi&color=yellow&book=2":     "h3",
		"q=kode+arsitektur":              "", // the words are in different texts of h3
		"q=rahasia":                      "",
		"q=umum":                         "",
		"q=%22%28*":                      "",
		"q=kode+OR+arsitektur":           "",
		"q=quote:kode":                   "",
		"q=" + url.QueryEscape(`"kode"`): "h3 h2",
		"q=itektur":                      "",
	} {
		ids, next := a.find(budi, query)
		if strings.Contains(query, "arsi") || strings.Contains(query, "ARSI") {
			// The order is that of the scores: compare as sets.
			if len(ids) != len(strings.Fields(want)) || !sameSet(ids, strings.Fields(want)) {
				t.Errorf("%s: got %v, want %s in any order", query, ids, want)
			}
		} else if got := strings.Join(ids, " "); got != want {
			t.Errorf("%s: got %s, want %s", query, got, want)
		}
		if next != "" {
			t.Errorf("%s: there is a next page", query)
		}
	}
	a.wantFound(siti, "q=rahasia&type=page_note", "n5")
	a.wantFound(admin, "", "")
}

func sameSet(a, b []string) bool {
	set := map[string]bool{}
	for _, x := range a {
		set[x] = true
	}
	for _, x := range b {
		if !set[x] {
			return false
		}
	}
	return len(set) == len(b)
}

func TestSearchMatchesContract(t *testing.T) {
	a := newSampleAPI(t)
	at := func(s string) { a.now = must(time.Parse(time.RFC3339, s)) }
	at("2026-12-20T13:05:00Z")
	a.create(budi, "/highlights", `{"book_id":1,"page":12,"rects":[[0.12,0.34,0.70,0.02]],"quote":"Arsitektur yang baik membuat sistem mudah dipahami dan dikembangkan.","is_public":true}`)
	at("2026-12-20T13:06:00Z")
	a.create(budi, "/notes", `{"book_id":1,"highlight_id":1,"body":"Bandingkan dengan bab 5."}`)
	at("2026-12-20T13:10:00Z")
	a.create(budi, "/notes", `{"book_id":1,"page":15,"body":"Catatan halaman tanpa highlight."}`)
	at("2026-12-21T19:45:00Z")
	a.create(budi, "/highlights", `{"book_id":1,"page":45,"color":"green","rects":[[0.1,0.52,0.78,0.018],[0.1,0.545,0.41,0.018]],
		"quote":"Ketergantungan kode sumber harus mengarah ke dalam,\nmenuju kebijakan tingkat tinggi."}`)
	for name, query := range map[string]string{"AnnotationSearchBudiAll": "", "AnnotationSearchBudiQuery": "q=arsitektur&color=yellow"} {
		// The example has other ids.
		want := string(must(json.Marshal(example(t, name))))
		want = strings.NewReplacer(`"id":10,`, `"id":1,`, `"id":11,`, `"id":2,`, `"highlight_id":10`, `"highlight_id":1`, `"id":20,`, `"id":1,`, `"id":21,`, `"id":2,`).Replace(want)
		got := a.do(budi, "GET", "/annotations?"+query, "").Body.Bytes()
		if !reflect.DeepEqual(decode[any](t, got), decode[any](t, []byte(want))) {
			t.Errorf("%s:\n got %s\nwant %s", name, got, want)
		}
	}
	if catalog.CoverURL(1, "") != nil {
		t.Error("a cover URL without a cover")
	}
}

// More matches and shorter texts come first. What others write changes neither
// the order nor the pages: it would tell which words they use.
func TestSearchOrder(t *testing.T) {
	a := newAPI(t)
	filler := strings.Repeat("lain ", 60)
	a.addNote(budi, 1, "alfa beta "+filler)      // n1
	a.addNote(budi, 1, "alfa beta")              // n2
	a.addNote(budi, 1, "alfa beta alfa "+filler) // n3
	a.addNote(budi, 1, "alfa beta beta "+filler) // n4
	a.addHL(budi, 1, "red", "alfa beta "+filler, "alfa beta alfa beta")
	const want = "h1 n2 n4 n3 n1"
	a.wantFound(budi, "q=alfa+beta", want)
	for _, text := range []string{"gama delta " + filler, "gama delta gama " + filler, "gama delta delta " + filler, "gama delta"} { // h2 to h5
		a.addHL(budi, 1, "red", text, "")
	}
	a.wantFound(budi, "q=gama+delta", "h5 h3 h4 h2")
	first, cursor := a.find(budi, "q=alfa+beta&limit=2")
	rec := a.do(budi, "GET", "/annotations?q=alfa+beta", "").Body.String()
	for i := range 40 {
		a.addNote(siti, 1, strings.Repeat([]string{"alfa ", "beta "}[i%7/6], 20)+filler)
		a.addHL(siti, 1, "red", strings.Repeat([]string{"gama ", "delta "}[i%7/6], 20)+filler, "")
	}
	a.wantFound(budi, "q=gama+delta", "h5 h3 h4 h2")
	if got := a.do(budi, "GET", "/annotations?q=alfa+beta", "").Body.String(); got != rec {
		t.Errorf("annotations of another user changed the result to %s", got)
	}
	second, _ := a.find(budi, "q=alfa+beta&limit=9&cursor="+cursor)
	if got := strings.Join(append(first, second...), " "); got != want {
		t.Errorf("pages %s, want %s", got, want)
	}
}

func TestSearchPages(t *testing.T) {
	a := newAPI(t)
	for i := range 24 {
		if i%3 == 0 {
			a.addNote(budi, 1+i%2, "kode")
		} else {
			a.addHL(budi, 1+i%2, "red", "kode", "")
		}
		if i%6 == 5 { // up to 6 of the same second, of both types
			a.now = a.now.Add(time.Second)
		}
	}
	for _, query := range []string{"", "q=kode", "type=note", "book=2", "q=kode&type=highlight"} {
		all, _ := a.find(budi, query+"&limit=100")
		for _, limit := range []int{1, 2, 5, len(all), 100} {
			var got []string
			cursor := ""
			for page := 0; page <= len(all); page++ {
				ids, next := a.find(budi, fmt.Sprintf("%s&limit=%d&cursor=%s", query, limit, cursor))
				if got = append(got, ids...); next == "" {
					break
				}
				if len(ids) != limit {
					t.Errorf("%q: %d items on a page of %d", query, len(ids), limit)
				}
				cursor = next
			}
			if !reflect.DeepEqual(got, all) {
				t.Errorf("%q in pages of %d: got %v, want %v", query, limit, got, all)
			}
		}
	}

	// Highlights and page notes are numbered separately: here the notes of a second
	// have higher ids than the highlights.
	for range 20 {
		a.addNote(siti, 1, "x")
	}
	a.addHL(admin, 1, "red", "lama", "")
	a.now = a.now.Add(time.Second)
	for range 5 {
		a.addHL(admin, 1, "red", "x", "")
	}
	a.addNote(admin, 1, "x")
	want, _ := a.find(admin, "")
	var got []string
	for cursor, more := "", true; more; more = cursor != "" {
		var ids []string
		ids, cursor = a.find(admin, "limit=1&cursor="+cursor)
		got = append(got, ids...)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("one by one %v, want %v", got, want)
	}

	// New and deleted items do not shift the others.
	all, _ := a.find(budi, "limit=100")
	first, cursor := a.find(budi, "limit=5")
	a.addNote(budi, 1, "baru")
	kind := map[byte]string{'h': "/highlights/", 'n': "/notes/"}
	if rec := a.do(budi, "DELETE", kind[first[4][0]]+first[4][1:], ""); rec.Code != 204 { // the one the cursor points to
		t.Fatal(rec.Code)
	}
	if rest, _ := a.find(budi, "limit=100&cursor="+cursor); !reflect.DeepEqual(rest, all[5:]) {
		t.Errorf("after changes: got %v, want %v", rest, all[5:])
	}
}

func TestSearchParameters(t *testing.T) {
	a := newAPI(t)
	for range 3 {
		a.addNote(budi, 1, "kode")
		a.addNote(siti, 1, "kode")
	}
	_, cursor := a.find(budi, "q=kode&limit=1")
	for query, want := range map[string]string{
		"limit=0":                            `422 "limit":"harus antara 1 dan 100"`,
		"limit=101":                          `422 "limit"`,
		"limit=99999999999999999999":         `422 "limit"`,
		"limit=x":                            `400 "bad_request"`,
		"book=0":                             `422 "book":"harus minimal 1"`,
		"book=a":                             `400 "bad_request"`,
		"color=pink":                         `422 "color"`,
		"type=bookmark":                      `422 "type"`,
		"q=" + strings.Repeat("é", 201):      `422 "q":"maksimal 200 karakter"`,
		"q=%zz":                              `400 "bad_request"`,
		"cursor=x":                           `400 "bad_request"`,
		"cursor=" + cursor:                   `400 "bad_request"`,
		"q=kode&book=1&cursor=" + cursor:     `400 "bad_request"`,
		"q=kode&cursor=" + cursor + "AA":     `400 "bad_request"`,
		"cursor=" + strings.Repeat("A", 513): `400 "bad_request"`,
	} {
		status, text, _ := strings.Cut(want, " ")
		if rec := a.do(budi, "GET", "/annotations?"+query, ""); fmt.Sprint(rec.Code) != status || !strings.Contains(rec.Body.String(), text) {
			t.Errorf("%.60s: %d %s, want %s", query, rec.Code, rec.Body, want)
		}
	}
	if rec := a.do(siti, "GET", "/annotations?q=kode&cursor="+cursor, ""); rec.Code != 400 {
		t.Errorf("cursor of another user: %d", rec.Code)
	}
	// Whatever a forged cursor says, there is an answer, and only own items.
	for _, p := range []position{{}, {rank: math.MaxUint64, note: true, id: math.MinInt64}, {rank: 1 << 40, id: math.MaxInt64}} {
		s := search{userID: budi}
		query := "cursor=" + p.encode(s.fingerprint(false, ""))
		if rec := a.do(budi, "GET", "/annotations?"+query, ""); rec.Code != 200 {
			t.Errorf("cursor %+v: %d %s", p, rec.Code, rec.Body)
		}
	}
	a.wantFound(budi, "limit=100&q="+url.QueryEscape(strings.Repeat("k ko kod ", 20)+"kode"), "n5 n3 n1")
}
