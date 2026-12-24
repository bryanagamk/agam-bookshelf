package review_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/review"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
)

// The users of the test database. The session of each says the same role.
const (
	nobody = 0
	budi   = 1
	siti   = 2 // contributor
	admin  = 3
)

var roles = map[int64]auth.Role{budi: auth.RoleReader, siti: auth.RoleContributor, admin: auth.RoleAdmin}

// api is the whole server with books 1 and 2 and no reviews.
type api struct {
	*testing.T
	db  *db.DB
	h   http.Handler
	log bytes.Buffer
}

func newAPI(t *testing.T) *api {
	t.Helper()
	a := &api{T: t, db: dbtest.NewFile(t)}
	a.exec(`INSERT INTO users (email, display_name, password_hash, role) VALUES
		('budi@example.com', 'Budi', '', 'reader'), ('siti@example.com', 'Siti Rahma', '', 'contributor'), ('admin@example.com', 'admin', '', 'admin')`)
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error {
		for i := int64(1); i <= 2; i++ {
			if _, err := tx.ExecContext(ctx, `INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count)
				VALUES (?1, 'Buku ' || ?1, 'k', 1, ?1, 9)`, i); err != nil {
				return err
			}
			if err := db.BooksFTS.Insert(ctx, tx, i); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	a.h = server.New(fstest.MapFS{"index.html": {}}, &app.Deps{DB: a.db, Logger: slog.New(slog.NewTextHandler(&a.log, nil)), Authenticate: authenticate})
	return a
}

// authenticate stands for a session that was valid when it was checked: the user
// comes from the header, and may be deleted or have another role by now.
func authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := auth.User{Role: auth.RoleReader}
		if _, err := fmt.Sscan(r.Header.Get("Test-User"), &u.ID); err == nil && u.ID != nobody {
			if role, ok := roles[u.ID]; ok {
				u.Role = role
			}
			r = r.WithContext(auth.WithUser(r.Context(), u))
		}
		next.ServeHTTP(w, r)
	})
}

// do sends a request such as "DELETE /reviews/1".
func (a *api) do(user int, request, body string) *httptest.ResponseRecorder {
	method, path, _ := strings.Cut(request, " ")
	r := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
	r.Header.Set("Test-User", fmt.Sprint(user))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

func (a *api) exec(query string, args ...any) {
	a.Helper()
	if err := a.db.Write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(query, args...)
		return err
	}); err != nil {
		a.Fatal(err)
	}
}

func (a *api) wantStatus(rec *httptest.ResponseRecorder, status int, code string) {
	a.Helper()
	if rec.Code != status || code != "" && !strings.Contains(rec.Body.String(), `"code":"`+code+`"`) {
		a.Errorf("got %d %s, want %d %s", rec.Code, rec.Body, status, code)
	}
}

const mine = "PUT /books/1/reviews/mine"

// save writes a review of book 1.
func (a *api) save(user, status, rating int, comment string) (r review.Review) {
	a.Helper()
	body, err := json.Marshal(map[string]any{"rating": rating, "comment": comment})
	if err != nil {
		a.Fatal(err)
	}
	rec := a.do(user, mine, string(body))
	if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil || rec.Code != status {
		a.Fatalf("got %d %s, want %d", rec.Code, rec.Body, status)
	}
	return r
}

func (a *api) list(user int, query string) (p review.Page) {
	a.Helper()
	rec := a.do(user, "GET /books/1/reviews"+query, "")
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil || rec.Code != http.StatusOK {
		a.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	return p
}

func TestReviews(t *testing.T) {
	a := newAPI(t)
	rec := a.do(budi, "GET /books/1/reviews", "")
	if got := strings.TrimSpace(rec.Body.String()); got != `{"summary":{"average":null,"count":0,"rating_counts":[0,0,0,0,0]},"mine":null,"items":[],"next_cursor":null}` {
		t.Errorf("without reviews: %s", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control %q", got)
	}

	first := a.save(budi, http.StatusCreated, 4, "Bagus.\n\nSangat <b>rapi</b>.")
	second := a.save(siti, http.StatusCreated, 1, "")
	if first.Comment != "Bagus.\n\nSangat <b>rapi</b>." || first.Owner != (review.Owner{ID: budi, DisplayName: "Budi"}) || first.BookID != 1 {
		t.Errorf("created %+v", first)
	}
	want := review.Summary{Count: 2, RatingCounts: [5]int64{1, 0, 0, 1, 0}}
	average := 2.5
	want.Average = &average
	for user, own := range map[int]*review.Review{budi: &first, siti: &second, admin: nil} {
		p := a.list(user, "")
		if !reflect.DeepEqual(p, review.Page{Summary: want, Mine: own, Items: []review.Review{second, first}}) {
			t.Errorf("user %d sees %+v", user, p)
		}
	}
	if rec := a.do(budi, "GET /books/2/reviews", ""); !strings.Contains(rec.Body.String(), `"count":0`) {
		t.Errorf("the other book: %s", rec.Body)
	}
}

func TestReplace(t *testing.T) {
	a := newAPI(t)
	first := a.save(budi, http.StatusCreated, 2, "Lama")
	a.save(siti, http.StatusCreated, 5, "")
	a.exec("UPDATE reviews SET created_at = '2026-01-01 00:00:00', updated_at = '2026-01-01 00:00:00'")

	same := a.save(budi, http.StatusOK, 2, " Lama\r\n")
	if !same.UpdatedAt.Equal(same.CreatedAt) {
		t.Errorf("saving the same again counts as a change: %+v", same)
	}
	changed := a.save(budi, http.StatusOK, 3, "Baru")
	if changed.ID != first.ID || changed.Rating != 3 || changed.Comment != "Baru" || !changed.UpdatedAt.After(changed.CreatedAt) {
		t.Errorf("replaced by %+v", changed)
	}
	// It replaces everything, and keeps its place in the list.
	rec := a.do(budi, mine, `{"rating":5}`)
	if a.wantStatus(rec, 200, ""); !strings.Contains(rec.Body.String(), `"comment":""`) {
		t.Errorf("without a comment: %s", rec.Body)
	}
	if p := a.list(budi, ""); len(p.Items) != 2 || p.Items[1].ID != first.ID || p.Summary.RatingCounts != [5]int64{4: 2} {
		t.Errorf("after the change: %+v", p)
	}
}

func TestConcurrentSaves(t *testing.T) {
	a := newAPI(t)
	const n = 20
	statuses := make([]int, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			statuses[i] = a.do(budi, mine, fmt.Sprintf(`{"rating":%d,"comment":"%d"}`, i%5+1, i)).Code
		})
	}
	wg.Wait()
	created := 0
	for _, status := range statuses {
		switch status {
		case http.StatusCreated:
			created++
		case http.StatusOK:
		default:
			t.Errorf("status %d", status)
		}
	}
	if p := a.list(budi, ""); created != 1 || p.Summary.Count != 1 || len(p.Items) != 1 {
		t.Errorf("created %d times, now %+v", created, p)
	}
}

func TestValidation(t *testing.T) {
	a := newAPI(t)
	for body, field := range map[string]string{
		`{}`:                          "rating",
		`{"rating":0}`:                "rating",
		`{"rating":6}`:                "rating",
		`{"rating":4.5}`:              "rating",
		`{"rating":"4"}`:              "rating",
		`{"rating":null}`:             "rating",
		`{"rating":4,"comment":null}`: "comment",
		`{"rating":4,"user_id":2}`:    "user_id",
		`{"rating":4,"comment":"` + strings.Repeat("é", 2001) + `"}`: "comment",
	} {
		rec := a.do(budi, mine, body)
		if a.wantStatus(rec, 422, "validation_failed"); !strings.Contains(rec.Body.String(), `"`+field+`":`) {
			t.Errorf("%.60s: %s", body, rec.Body)
		}
	}
	a.wantStatus(a.do(budi, mine, `{"rating":4,"comment":"`+strings.Repeat("a", 33<<10)+`"}`), 413, "payload_too_large")
	if p := a.list(budi, ""); p.Summary.Count != 0 {
		t.Fatalf("an invalid review was saved: %+v", p)
	}
	// The longest possible comment, also in the longest spelling.
	a.wantStatus(a.do(budi, mine, `{"rating":4,"comment":"`+strings.Repeat(`\ud83d\ude00`, 2000)+`"}`), 201, "")
}

func TestComments(t *testing.T) {
	a := newAPI(t)
	for comment, want := range map[string]string{
		"  satu\r\ndua\rtiga\u2028empat \n": "satu\ndua\ntiga\nempat",
		"a\tb\x00c":                         "a b c",
		"\u202eterbalik\u202c":              "terbalik",
		" \u200b\n\u3164 ":                  "",
		"👨‍👩‍👧 😀":                           "👨‍👩‍👧 😀",
	} {
		a.exec("DELETE FROM reviews")
		if got := a.save(budi, http.StatusCreated, 3, comment).Comment; got != want {
			t.Errorf("%q became %q, want %q", comment, got, want)
		}
	}
}

func TestPaging(t *testing.T) {
	a := newAPI(t)
	for i := range 5 {
		a.exec("INSERT INTO users (id, email, display_name, password_hash) VALUES (?1, ?1, 'P' || ?1, '')", 10+i)
		a.exec("INSERT INTO reviews (id, user_id, book_id, rating) VALUES (?, ?, 1, 3)", 1+i, 10+i)
	}
	var ids []int64
	p := a.list(budi, "?limit=2")
	for {
		for _, r := range p.Items {
			ids = append(ids, r.ID)
		}
		if p.Summary.Count < 4 {
			t.Errorf("summary of a page: %+v", p.Summary)
		}
		if p.NextCursor == nil {
			break
		}
		// Neither a new review nor the deletion of the last one shown shifts the rest.
		if len(ids) == 2 {
			a.save(siti, http.StatusCreated, 5, "")
			a.exec("DELETE FROM reviews WHERE id = ?", ids[1])
		}
		p = a.list(budi, "?limit=2&cursor="+*p.NextCursor)
	}
	if !reflect.DeepEqual(ids, []int64{5, 4, 3, 2, 1}) {
		t.Errorf("ids %v", ids)
	}

	next := *a.list(budi, "?limit=1").NextCursor
	for _, path := range []string{"/books/2/reviews?cursor=" + next, "/books/1/reviews?cursor=!", "/books/1/reviews?cursor=" + next + "A", "/books/1/reviews?limit=x"} {
		a.wantStatus(a.do(budi, "GET "+path, ""), 400, "bad_request")
	}
	for _, limit := range []string{"0", "101", "99999999999999999999"} {
		a.wantStatus(a.do(budi, "GET /books/1/reviews?limit="+limit, ""), 422, "validation_failed")
	}
}

func TestAccess(t *testing.T) {
	a := newAPI(t)
	r := a.save(budi, http.StatusCreated, 4, "x")
	del := fmt.Sprintf("DELETE /reviews/%d", r.ID)
	for _, request := range []string{"GET /books/1/reviews", mine, del} {
		body := ""
		if request == mine {
			body = `{"rating":1}`
		}
		a.wantStatus(a.do(nobody, request, body), 401, "unauthorized")
		a.wantStatus(a.do(99, request, body), 401, "unauthorized") // deleted since the session was checked
	}
	for _, book := range []string{"3", "0", "x"} {
		a.wantStatus(a.do(budi, "GET /books/"+book+"/reviews", ""), 404, "not_found")
		a.wantStatus(a.do(budi, "PUT /books/"+book+"/reviews/mine", `{"rating":1}`), 404, "not_found")
	}
	a.wantStatus(a.do(admin, mine, `{"rating":1}`), 403, "forbidden")
	a.wantStatus(a.do(siti, del, ""), 403, "forbidden")
	a.wantStatus(a.do(budi, "DELETE /reviews/99", ""), 404, "not_found")
	if p := a.list(budi, ""); p.Summary.Count != 1 || p.Mine.Rating != 4 {
		t.Errorf("changed by a refused request: %+v", p)
	}
	a.wantStatus(a.do(budi, del, ""), 204, "")
	a.wantStatus(a.do(budi, del, ""), 404, "not_found")
	if strings.Contains(a.log.String(), "delete_review") {
		t.Errorf("deleting one's own is no moderation: %s", &a.log)
	}
}

func TestModeration(t *testing.T) {
	a := newAPI(t)
	r := a.save(budi, http.StatusCreated, 4, "rahasia")
	a.wantStatus(a.do(admin, fmt.Sprintf("DELETE /reviews/%d", r.ID), ""), 204, "")
	log := a.log.String()
	if want := fmt.Sprintf("msg=audit action=delete_review actor_id=3 owner_id=1 book_id=1 review_id=%d", r.ID); !strings.Contains(log, want) || strings.Contains(log, "rahasia") {
		t.Errorf("log %s, want %s", log, want)
	}
	if p := a.list(budi, ""); p.Mine != nil || p.Summary.Count != 0 {
		t.Errorf("still there: %+v", p)
	}
}

// The role may change between the check of the session and the write.
func TestRoleChangedMeanwhile(t *testing.T) {
	a := newAPI(t)
	r := a.save(budi, http.StatusCreated, 4, "")
	a.exec("UPDATE users SET role = CASE id WHEN 3 THEN 'reader' ELSE 'admin' END")
	a.wantStatus(a.do(siti, mine, `{"rating":1}`), 403, "forbidden")
	a.wantStatus(a.do(admin, fmt.Sprintf("DELETE /reviews/%d", r.ID), ""), 403, "forbidden")
	a.wantStatus(a.do(admin, mine, `{"rating":1}`), 201, "")
	// Who became an admin can still delete the own review.
	a.wantStatus(a.do(budi, fmt.Sprintf("DELETE /reviews/%d", r.ID), ""), 204, "")
}

func TestCascade(t *testing.T) {
	a := newAPI(t)
	count := func() (n int) {
		if err := a.db.Read().QueryRowContext(t.Context(), "SELECT count(*) FROM reviews").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	a.save(budi, http.StatusCreated, 4, "")
	a.save(siti, http.StatusCreated, 4, "")
	a.wantStatus(a.do(siti, "PUT /books/2/reviews/mine", `{"rating":2}`), 201, "")
	ctx := context.Background()
	if err := a.db.Write(ctx, func(tx *sql.Tx) error { return db.DeleteUser(ctx, tx, budi) }); err != nil {
		t.Fatal(err)
	}
	if n := count(); n != 2 {
		t.Errorf("%d reviews after deleting a user, want 2", n)
	}
	if err := a.db.Write(ctx, func(tx *sql.Tx) error { return db.DeleteBook(ctx, tx, 1) }); err != nil {
		t.Fatal(err)
	}
	if n := count(); n != 1 {
		t.Errorf("%d reviews after deleting a book, want 1", n)
	}
}

func TestListUsesTheIndex(t *testing.T) {
	a := newAPI(t)
	rows, err := a.db.Read().QueryContext(t.Context(), "EXPLAIN QUERY PLAN SELECT id FROM reviews WHERE book_id = 1 AND id < 9 ORDER BY id DESC LIMIT 3")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	plan := ""
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan += detail + "; "
	}
	if err := rows.Err(); err != nil || !strings.Contains(plan, "idx_reviews_book") || strings.Contains(plan, "TEMP") {
		t.Errorf("plan %s, err %v", plan, err)
	}
}
