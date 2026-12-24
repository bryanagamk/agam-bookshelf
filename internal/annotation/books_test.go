package annotation

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestAnnotatedBooks(t *testing.T) {
	a := newAPI(t)
	get := func(user int) string {
		t.Helper()
		rec := a.do(user, "GET", "/annotations/books", "")
		if rec.Code != 200 {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
		return strings.TrimSpace(rec.Body.String())
	}
	if got := get(budi); got != `{"items":[]}` {
		t.Errorf("without annotations: %s", got)
	}
	a.addHL(budi, 1, "yellow", "satu", "catatan highlight")
	a.addHL(budi, 1, "green", "dua", "")
	a.addNote(budi, 1, "catatan halaman")
	a.addHL(siti, 1, "yellow", "milik siti", "")
	a.create(siti, "/notes", `{"book_id":2,"page":1,"body":"umum","is_public":true}`)
	const one = `{"book":{"id":1,"title":"A","cover_url":null,"page_count":432},"counts":{"bookmarks":0,"highlights":2,"notes":2}}`
	if got := get(budi); got != `{"items":[`+one+`]}` {
		t.Errorf("only own annotations count: %s", got)
	}
	// A bookmark alone is enough, and the last annotated book comes first.
	a.now = a.now.Add(time.Minute)
	a.create(budi, "/bookmarks", `{"book_id":2,"page":3}`)
	const two = `{"book":{"id":2,"title":"B","cover_url":null,"page_count":432},"counts":{"bookmarks":1,"highlights":0,"notes":0}}`
	if got := get(budi); got != `{"items":[`+two+`,`+one+`]}` {
		t.Errorf("got %s", got)
	}
	a.now = a.now.Add(time.Minute)
	a.addNote(budi, 1, "lagi")
	if got := get(budi); !strings.HasPrefix(got, `{"items":[{"book":{"id":1,`) {
		t.Errorf("order: %s", got)
	}
	if rec := a.do(0, "GET", "/annotations/books", ""); rec.Code != 401 {
		t.Errorf("without login: %d", rec.Code)
	}
}

func TestAnnotatedBooksMatchesContract(t *testing.T) {
	a := newSampleAPI(t)
	a.addHL(budi, 1, "yellow", "satu", "catatan")
	a.addHL(budi, 1, "green", "dua", "")
	a.addNote(budi, 1, "halaman")
	a.create(budi, "/bookmarks", `{"book_id":1,"page":45}`)
	want := decode[any](t, must(json.Marshal(example(t, "AnnotatedBooksBudi"))))
	if got := decode[any](t, a.do(budi, "GET", "/annotations/books", "").Body.Bytes()); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
}
