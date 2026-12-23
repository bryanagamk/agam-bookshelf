package book

import (
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
)

func TestUpdate(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("Lama", false)
	before := e.get(1, id)

	b := decode[Detail](e, e.patch(id, `{"title":"  Bumi Manusia ","description":" Kisah\nMinke ","authors":["Zed"," Andi ","Zed"],"tags":["sastra","Klasik"],
		"series":"Tetralogi","series_index":1.5,"isbn":"9789799731234","publisher":"Hasta","published_year":1980,"language":"en"}`))
	if b.Title != "Bumi Manusia" || b.Description != "Kisah\nMinke" || !slices.Equal(b.Authors, []string{"Zed", "Andi"}) || !slices.Equal(b.Tags, []string{"Klasik", "sastra"}) ||
		*b.Series != "Tetralogi" || *b.SeriesIndex != 1.5 || b.ISBN != "9789799731234" || b.Publisher != "Hasta" || *b.PublishedYear != 1980 || b.Language != "en" {
		t.Errorf("got %+v", b)
	}
	if !b.UpdatedAt.After(before.UpdatedAt) || !b.CreatedAt.Equal(before.CreatedAt) {
		t.Errorf("times %v, %v", b.CreatedAt, b.UpdatedAt)
	}
	if got := e.get(1, id); !reflect.DeepEqual(got, b) {
		t.Errorf("stored %+v, answered %+v", got, b)
	}
	for q, want := range map[string]int{"lama": 0, "bumi": 1, "minke": 1, "zed": 1, "andi": 1, "klas": 1, "tetra": 1} {
		if got := e.search(q); len(got) != want {
			t.Errorf("q=%s finds %v, want %d", q, got, want)
		}
	}

	// Only what is sent changes, and every edit gets a new time.
	c := decode[Detail](e, e.patch(id, `{"publisher":""}`))
	if !c.UpdatedAt.After(b.UpdatedAt) {
		t.Errorf("updated_at %v after %v", c.UpdatedAt, b.UpdatedAt)
	}
	b.Publisher, b.UpdatedAt = "", c.UpdatedAt
	if !reflect.DeepEqual(c, b) {
		t.Errorf("got %+v, want %+v", c, b)
	}

	// The order of the authors is the one sent, also for names that exist.
	c = decode[Detail](e, e.patch(id, `{"authors":["Andi","Baru","Zed"],"published_year":null}`))
	if !slices.Equal(c.Authors, []string{"Andi", "Baru", "Zed"}) || c.PublishedYear != nil {
		t.Errorf("got %+v", c)
	}
	c = decode[Detail](e, e.patch(id, `{"authors":[],"tags":[],"description":""}`))
	if len(c.Authors) != 0 || len(c.Tags) != 0 || len(e.search("zed")) != 0 || len(e.search("minke")) != 0 {
		t.Errorf("got %+v", c)
	}
	if n := e.count("SELECT (SELECT count(*) FROM authors) + (SELECT count(*) FROM tags) + (SELECT count(*) FROM book_authors) + (SELECT count(*) FROM book_tags)"); n != 0 {
		t.Errorf("%d rows of authors and tags are left", n)
	}
}

func TestNamesAreShared(t *testing.T) {
	e := newEnv(t, nil)
	a, _, _ := e.addBook("A", false)
	b, _, _ := e.addBook("B", false)
	// The same name, with the accent encoded in two ways.
	decode[Detail](e, e.patch(a, `{"authors":["Ren\u00e9"],"tags":["x","y"]}`))
	decode[Detail](e, e.patch(b, `{"authors":["Rene\u0301"],"tags":["y"]}`))
	if n := e.count("SELECT count(*) FROM authors"); n != 1 {
		t.Errorf("%d authors, want 1", n)
	}
	decode[Detail](e, e.patch(a, `{"authors":["Lain"],"tags":[]}`))
	if got := e.get(1, b); !slices.Equal(got.Authors, []string{"René"}) || !slices.Equal(got.Tags, []string{"y"}) {
		t.Errorf("the other book changed: %+v", got)
	}
	if n := e.count("SELECT count(*) FROM tags"); n != 1 {
		t.Errorf("%d tags, want only y", n)
	}
}

func TestSeries(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("A", false)
	e.wantError(e.patch(id, `{"title":"Baru","series_index":2}`), 422, "validation_failed", "series_index")
	if e.get(1, id).Title != "A" {
		t.Error("a refused edit was saved in part")
	}
	for _, step := range []struct {
		body, series string
		index        float64 // -1: null
	}{
		{`{"series_index":null}`, "", -1},
		{`{"series":"S"}`, "S", -1},
		{`{"series_index":2}`, "S", 2},
		{`{"series":"T"}`, "T", 2},
		{`{"series_index":null}`, "T", -1},
		{`{"series":"T","series_index":0}`, "T", 0},
		{`{"series":null}`, "", -1},
		{`{"series":"S","series_index":1}`, "S", 1},
		{`{"series":" ","series_index":3}`, "", -1},
	} {
		b := decode[Detail](e, e.patch(id, step.body))
		series, index := "", -1.0
		if b.Series != nil {
			series = *b.Series
		}
		if b.SeriesIndex != nil {
			index = *b.SeriesIndex
		}
		if series != step.series || index != step.index {
			t.Errorf("%s: series %q %v, want %q %v", step.body, series, index, step.series, step.index)
		}
	}
}

func TestInvalidUpdates(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("Tetap", false)
	before := e.get(1, id)
	names := func(n int, name string) string {
		list := make([]string, n)
		for i := range list {
			list[i] = fmt.Sprintf(`"%s%d"`, name, i)
		}
		return "[" + strings.Join(list, ",") + "]"
	}
	long := strings.Repeat("é", 501)
	for _, c := range []struct {
		body   string
		fields []string
	}{
		{`{}`, nil},
		{`{"title":""}`, []string{"title"}},
		{`{"title":" \t "}`, []string{"title"}},
		{`{"title":"\u200b\u2060 \ufeff"}`, []string{"title"}},
		{`{"authors":["\u3164"]}`, []string{"authors"}},
		{`{"tags":["ok","\u200d"]}`, []string{"tags"}},
		{`{"series":"a\u3164b","publisher":"\u0301"}`, []string{"series", "publisher"}},
		{`{"title":null}`, []string{"title"}},
		{`{"title":"a\nb"}`, []string{"title"}},
		{`{"title":"a\u0000b"}`, []string{"title"}},
		{`{"title":"` + long + `"}`, []string{"title"}},
		{`{"description":"` + strings.Repeat("a", 10_001) + `"}`, []string{"description"}},
		{`{"description":"\u0000"}`, []string{"description"}},
		{`{"description":null}`, []string{"description"}},
		{`{"authors":null}`, []string{"authors"}},
		{`{"authors":[""]}`, []string{"authors"}},
		{`{"authors":[null]}`, []string{"authors"}},
		{`{"authors":["` + long[:402] + `"]}`, []string{"authors"}},
		{`{"authors":` + names(21, "a") + `}`, []string{"authors"}},
		{`{"tags":` + names(31, "t") + `}`, []string{"tags"}},
		{`{"tags":["` + strings.Repeat("a", 51) + `"]}`, []string{"tags"}},
		{`{"series":"` + long[:402] + `"}`, []string{"series"}},
		{`{"series":"S","series_index":-1}`, []string{"series_index"}},
		{`{"series_index":"1"}`, []string{"series_index"}},
		{`{"isbn":"978-0-13-449416-6"}`, []string{"isbn"}},
		{`{"isbn":"123"}`, []string{"isbn"}},
		{`{"publisher":"` + long[:402] + `"}`, []string{"publisher"}},
		{`{"published_year":2101}`, []string{"published_year"}},
		{`{"published_year":-1}`, []string{"published_year"}},
		{`{"published_year":1.5}`, []string{"published_year"}},
		{`{"language":""}`, []string{"language"}},
		{`{"language":"Indonesia"}`, []string{"language"}},
		{`{"language":"id\n"}`, []string{"language"}},
		{`{"page_count":5}`, []string{"page_count"}},
		{`{"title":"","isbn":"1","language":"X"}`, []string{"title", "isbn", "language"}},
	} {
		e.Log(c.body[:min(60, len(c.body))])
		e.wantError(e.patch(id, c.body), 422, "validation_failed", c.fields...)
	}
	e.wantError(e.patch(id, `[]`), 400, "bad_request")
	e.wantError(e.do(1, http.MethodPatch, fmt.Sprintf("/books/%d", id), "text/plain", `{}`), 415, "unsupported_media_type")
	e.wantError(e.patch(id, `{"title":"`+strings.Repeat("a", maxUpdateBytes)+`"}`), 413, "payload_too_large")
	if after := e.get(1, id); !reflect.DeepEqual(after, before) {
		t.Errorf("changed to %+v", after)
	}
}

// Everything at its limit, written as escape sequences, is accepted.
func TestLargestUpdate(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("A", false)
	emoji := func(n int) string { return strings.Repeat(`\ud83d\ude00`, n) }
	list := func(n, length int) string {
		items := make([]string, n)
		for i := range items {
			items[i] = fmt.Sprintf(`"%s%02d"`, emoji(length-2), i)
		}
		return strings.Join(items, ",")
	}
	b := decode[Detail](e, e.patch(id, fmt.Sprintf(`{"title":"%s","description":"%s","authors":[%s],"tags":[%s],"series":"%s","publisher":"%s"}`,
		emoji(500), emoji(10_000), list(20, 200), list(30, 50), emoji(200), emoji(200))))
	if len(b.Authors) != 20 || len(b.Tags) != 30 {
		t.Errorf("%d authors, %d tags", len(b.Authors), len(b.Tags))
	}
}

func TestConcurrentUpdates(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("A", false)
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			if rec := e.patch(id, fmt.Sprintf(`{"title":"T%d","authors":["A%d","B"],"tags":["t%d"]}`, i, i, i)); rec.Code != http.StatusOK {
				t.Errorf("status %d: %s", rec.Code, rec.Body)
			}
		})
	}
	wg.Wait()
	b := e.get(1, id)
	n := strings.TrimPrefix(b.Title, "T")
	if !slices.Equal(b.Authors, []string{"A" + n, "B"}) || !slices.Equal(b.Tags, []string{"t" + n}) || e.count("SELECT count(*) FROM authors") != 2 {
		t.Errorf("mixed edits: %+v", b)
	}
}
