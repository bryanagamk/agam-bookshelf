package book

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// uploadAs uploads a file as a user, private or not, and completes it.
func (e *env) uploadAs(user int64, private, pdf string) (rec int, body string) {
	e.Helper()
	created := e.createUpload(user, `{"filename":"Judul Rahasia.pdf","size_bytes":1`+private+`}`)
	if created.Code != http.StatusCreated {
		e.Fatalf("status %d: %s", created.Code, created.Body)
	}
	created.Code = http.StatusOK // for decode
	id := decode[uploadSession](e, created).UploadID
	e.put(storage.UploadPDFKey(id), pdf)
	r := e.do(user, http.MethodPost, "/uploads/"+id+"/complete", "", "")
	return r.Code, r.Body.String()
}

func TestPrivateUpload(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id = 2", auth.RoleContributor)
	for i, c := range []struct {
		choice string
		want   bool
	}{{`,"is_private":true`, true}, {`,"is_private":false`, false}, {"", false}} {
		status, body := e.uploadAs(2, c.choice, fixture(t, "text-with-metadata.pdf")+fmt.Sprintf("%%%d\n", i))
		if status != 200 || !strings.Contains(body, fmt.Sprintf(`"is_private":%v`, c.want)) || !strings.Contains(body, `"created"`) {
			t.Errorf("%q: %d %s", c.choice, status, body)
		}
		if n := e.count("SELECT count(*) FROM books WHERE is_private = ? AND uploaded_by = 2 AND id = (SELECT max(id) FROM books)", c.want); n != 1 {
			t.Errorf("%q: the book is stored otherwise", c.choice)
		}
	}
	e.wantError(e.createUpload(2, `{"filename":"a.pdf","size_bytes":1,"is_private":"ya"}`), 422, "validation_failed", "is_private")
}

// The choice of the uploader and what the PDF says are saved in the same row.
func TestPrivateUploadKeepsImprint(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id = 2", auth.RoleContributor)
	pdf := selfPublished(`<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">© 2026 Sari Contoh</rdf:li></rdf:Alt></dc:rights>`)
	if status, body := e.uploadAs(2, `,"is_private":true`, pdf); status != 200 {
		t.Fatalf("status %d: %s", status, body)
	}
	if n := e.count(`SELECT count(*) FROM books WHERE is_private = 1 AND uploaded_by = 2
		AND publisher = 'Penerbit Contoh' AND published_year = 2026 AND series = 'Seri Kebun' AND series_index = 3 AND language = 'en'`); n != 1 {
		t.Error("the book is stored otherwise")
	}
}

func TestPrivateDuplicate(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id IN (2, 3)", auth.RoleContributor)
	pdf := fixture(t, "text-with-metadata.pdf")
	if status, body := e.uploadAs(2, `,"is_private":true`, pdf); status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	id := e.count("SELECT max(id) FROM books")
	refused := func(user int64, choice string) {
		t.Helper()
		status, body := e.uploadAs(user, choice, pdf)
		if want := `{"error":{"code":"duplicate_hidden","message":"` + errHiddenDuplicate.message + `"}}`; status != 422 || strings.TrimSpace(body) != want {
			t.Errorf("user %d: %d %s, want %s", user, status, body, want)
		}
		if e.books() != 1 || e.sessions() != 0 {
			t.Errorf("%d books, %d sessions", e.books(), e.sessions())
		}
	}
	existing := func(user int64) {
		t.Helper()
		status, body := e.uploadAs(user, "", pdf)
		if status != 200 || !strings.Contains(body, `"skipped_duplicate"`) || !strings.Contains(body, fmt.Sprintf(`"existing_book_id":%d,`, id)) {
			t.Errorf("user %d: %d %s", user, status, body)
		}
	}
	refused(3, "")
	refused(3, `,"is_private":true`)
	existing(1) // an admin
	existing(2)
	if n := e.count("SELECT count(*) FROM books WHERE is_private = 1"); n != 1 {
		t.Error("the upload of a duplicate changed the choice of the book")
	}
	e.exec("UPDATE books SET is_private = 0")
	existing(3)
}

// The book becomes private between the first look for a duplicate and the
// transaction, which looks again.
func TestDuplicateBecomesPrivateMeanwhile(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id = 3", auth.RoleContributor)
	pdf := fixture(t, "text-with-metadata.pdf")
	e.store.beforeCopy = func() error {
		e.store.beforeCopy = nil
		id, _, _ := e.addBook("Judul Rahasia", false)
		e.exec("UPDATE books SET is_private = 1, uploaded_by = 1, file_sha256 = ? WHERE id = ?", fmt.Sprintf("%x", sha256.Sum256([]byte(pdf))), id)
		return nil
	}
	if status, body := e.uploadAs(3, "", pdf); status != 422 || !strings.Contains(body, "duplicate_hidden") || strings.Contains(body, "Rahasia") {
		t.Errorf("%d %s", status, body)
	}
	if e.books() != 1 || e.sessions() != 0 {
		t.Errorf("%d books, %d sessions", e.books(), e.sessions())
	}
}

func TestChangePrivacy(t *testing.T) {
	e := newEnv(t, nil)
	e.exec("UPDATE users SET role = ? WHERE id IN (2, 3)", auth.RoleContributor)
	id, _, _ := e.addBook("Milik 2", true)
	e.exec("UPDATE books SET uploaded_by = 2 WHERE id = ?", id)
	target := fmt.Sprintf("/books/%d", id)
	set := func(user int64, value string) int {
		return e.sendJSON(user, http.MethodPatch, target, `{"is_private":`+value+`}`).Code
	}
	if got := set(3, "true"); got != 403 {
		t.Errorf("another contributor: %d, want 403", got)
	}
	if got := set(2, "true"); got != 200 || !e.get(2, id).IsPrivate || !e.get(1, id).IsPrivate {
		t.Errorf("the uploader: %d", got)
	}
	if got, want := fmt.Sprint(e.audited()), fmt.Sprintf("[update_book actor_id=2 book_id=%d fields=[is_private]]", id); got != want {
		t.Errorf("audit %s, want %s", got, want)
	}
	if got := set(3, "false"); got != 404 {
		t.Errorf("another contributor, private: %d, want 404", got)
	}
	// Nothing of it stays in the browser, also not for its uploader.
	cover := strings.TrimPrefix(*e.get(2, id).CoverURL, "/api")
	if rec := e.getFile(2, cover); rec.Code != 302 || rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("cover: %d %v", rec.Code, rec.Header())
	}
	if got := set(1, "false"); got != 200 || e.get(3, id).IsPrivate {
		t.Errorf("an admin: %d", got)
	}
	if rec := e.getFile(3, cover); rec.Code != 302 || rec.Header().Get("Cache-Control") != coverCacheControl {
		t.Errorf("cover of a public book: %d %v", rec.Code, rec.Header())
	}
}

// The spelling of a tag must not come from a book that the uploader cannot see.
func TestMergeTagsIgnoresHiddenBooks(t *testing.T) {
	e := newEnv(t, nil)
	id, _, _ := e.addBook("Milik 2", false)
	e.exec("UPDATE books SET uploaded_by = 2, is_private = 1 WHERE id = ?", id)
	e.exec("INSERT INTO tags (id, name) VALUES (1, 'RAHASIA')")
	e.exec("INSERT INTO book_tags (book_id, tag_id) VALUES (?, 1)", id)
	for viewer, want := range map[int64]string{1: "RAHASIA", 2: "RAHASIA", 3: "rahasia"} {
		e.write(func(ctx context.Context, tx *sql.Tx) error {
			got, err := mergeTags(ctx, tx, access.Viewer(viewer), []string{"rahasia"})
			if len(got) != 1 || got[0] != want {
				t.Errorf("user %d: %v, want %s", viewer, got, want)
			}
			return err
		})
	}
}
