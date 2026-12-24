package book

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// audited returns the audit lines logged since the last call, from the action on.
func (e *env) audited() (lines []string) {
	e.Helper()
	for line := range strings.Lines(e.log.String()) {
		if _, rest, ok := strings.Cut(line, "level=INFO msg=audit action="); ok {
			lines = append(lines, strings.TrimSpace(rest))
		}
	}
	e.log.Reset()
	return lines
}

func TestAudit(t *testing.T) {
	e := newEnv(t, nil)
	var all strings.Builder
	want := func(what string, lines ...string) {
		t.Helper()
		all.WriteString(e.log.String())
		if got := e.audited(); fmt.Sprint(got) != fmt.Sprint(lines) {
			t.Errorf("%s: logged %q, want %q", what, got, lines)
		}
	}
	status := func(rec interface{ Result() *http.Response }, status int) {
		t.Helper()
		if got := rec.Result().StatusCode; got != status {
			t.Fatalf("status %d, want %d", got, status)
		}
	}

	pdf := fixture(t, "text-with-metadata.pdf")
	status(e.complete(e.upload("Rahasia.pdf", pdf, jpegImage(t, 60, 90))), 200)
	id := int64(e.count("SELECT id FROM books"))
	want("upload", fmt.Sprintf("create_book actor_id=1 book_id=%d", id))
	status(e.complete(e.upload("Rahasia.pdf", pdf, "")), 200)
	want("duplicate")
	status(e.complete(e.upload("Rahasia.pdf", "bukan pdf", "")), 422)
	want("refused upload")

	const edit = `{"title":"Judul Rahasia","authors":["Penulis Rahasia"],"series":"Seri Rahasia","series_index":2,"published_year":2001}`
	status(e.patch(id, edit), 200)
	want("edit", fmt.Sprintf(`update_book actor_id=1 book_id=%d fields="[title authors series series_index published_year]"`, id))
	status(e.patch(id, edit), 200)
	want("same values")
	status(e.patch(id, `{"title":"Judul Rahasia","series":null}`), 200)
	want("removed series", fmt.Sprintf(`update_book actor_id=1 book_id=%d fields="[series series_index]"`, id))
	status(e.patch(id, `{"description":"Isi Rahasia","tags":["Tag Rahasia"],"isbn":"9780134494166","publisher":"Penerbit Rahasia","language":"jv"}`), 200)
	want("other fields", fmt.Sprintf(`update_book actor_id=1 book_id=%d fields="[description tags isbn publisher language]"`, id))
	status(e.patch(id, `{"series_index":3}`), 422) // refused inside the transaction
	status(e.patch(id, `{"title":""}`), 422)
	status(e.patch(99, `{"title":"Rahasia"}`), 404)
	status(e.do(2, "PATCH", fmt.Sprintf("/books/%d", id), "application/json", `{"title":"Rahasia"}`), 403)
	want("refused edits")

	status(e.putCover(id, jpegImage(t, 61, 90)), 200)
	want("cover", fmt.Sprintf("replace_cover actor_id=1 book_id=%d", id))
	status(e.putCover(id, "bukan gambar"), 415)
	status(e.putCover(99, jpegImage(t, 61, 90)), 404)
	want("refused covers")

	status(e.do(2, "DELETE", fmt.Sprintf("/books/%d", id), "", ""), 403)
	want("refused deletion")
	status(e.do(1, "DELETE", fmt.Sprintf("/books/%d", id), "", ""), 204)
	want("deletion", fmt.Sprintf("delete_book actor_id=1 book_id=%d", id))
	status(e.do(1, "DELETE", fmt.Sprintf("/books/%d", id), "", ""), 404)
	want("already deleted")

	if s := all.String(); strings.Contains(s, "Rahasia") || strings.Contains(s, "9780134494166") || strings.Contains(s, "@") {
		t.Errorf("private values are in the log: %s", s)
	}
}
