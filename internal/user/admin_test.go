package user_test

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/user"
)

const (
	notFound  = `{"error":{"code":"not_found","message":"Data tidak ditemukan."}}`
	forbidden = `{"error":{"code":"forbidden","message":"Anda tidak memiliki akses untuk tindakan ini."}}`
	loggedOut = `{"error":{"code":"unauthorized","message":"Silakan login terlebih dahulu."}}`
	lastAdmin = `{"error":{"code":"last_admin","message":"Admin terakhir tidak dapat dihapus atau diturunkan rolenya."}}`
	duplicate = `{"error":{"code":"duplicate","message":"Email sudah terdaftar.","details":{"field":"email"}}}`
)

func (a *api) admin() *http.Cookie {
	a.t.Helper()
	return a.login("admin@example.com", password)
}

func wantStatus(t *testing.T, rec *httptest.ResponseRecorder, status int) {
	t.Helper()
	if rec.Code != status || (status == 204 && rec.Body.Len() > 0) {
		t.Errorf("got %d %s, want %d", rec.Code, rec.Body, status)
	}
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder, status int) (v T) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil || rec.Code != status {
		t.Fatalf("got %d %s, want %d", rec.Code, rec.Body, status)
	}
	return v
}

func (a *api) count(query string) (n int) {
	a.t.Helper()
	if err := a.d.DB.Read().QueryRowContext(context.Background(), query).Scan(&n); err != nil {
		a.t.Fatal(err)
	}
	return n
}

// Every endpoint refuses visitors and, except updateMe, readers, and has no
// effect then. Afterwards the same requests succeed for an admin.
func TestAccess(t *testing.T) {
	a := newAPI(t)
	admin, reader := a.admin(), a.login("siti@example.com", password)
	endpoints := []struct {
		method, path, body string
		status             int
	}{
		{"GET", "/api/users", "", 200},
		{"POST", "/api/users", `{"email":"dewi@example.com","password":"sementara-dewi-789"}`, 201},
		{"GET", "/api/users/2", "", 200},
		{"PATCH", "/api/users/2", `{"display_name":"X","role":"admin"}`, 200},
		{"POST", "/api/users/2/reset-password", `{"new_password":"reset-siti-2026"}`, 204},
		{"DELETE", "/api/users/2", "", 204},
	}
	for _, e := range endpoints {
		wantJSON(t, a.request(e.method, e.path, e.body, nil), 401, loggedOut)
		wantJSON(t, a.request(e.method, e.path, e.body, reader), 403, forbidden)
	}
	wantJSON(t, a.do("PATCH", "me", `{"display_name":"X"}`, nil), 401, loggedOut)
	if a.count("SELECT count(*) FROM users") != 2 {
		t.Error("a refused request created or deleted a user")
	}
	wantJSON(t, a.do("POST", "login", credentials("siti@example.com", password), nil), 200, `{"user":`+siti+`}`)
	for _, e := range endpoints {
		rec := a.request(e.method, e.path, e.body, admin)
		wantStatus(t, rec, e.status)
		if e.status != 204 && rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s %s may be cached", e.method, e.path)
		}
	}
}

// The admin may have been deleted or demoted after the session was checked.
func TestAdminGoneMeanwhile(t *testing.T) {
	a := newAPI(t)
	var current auth.User
	a.d.Authenticate = func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), current)))
		})
	}
	a.h = server.New(fstest.MapFS{"index.html": {}}, a.d)
	for _, gone := range []struct {
		id     int64
		status int
		body   string
	}{{9, 401, loggedOut}, {2, 403, forbidden}} {
		current = auth.User{ID: gone.id, Role: auth.RoleAdmin}
		for _, req := range [][3]string{
			{"POST", "", `{"email":"dewi@example.com","password":"sementara-dewi-789"}`},
			{"PATCH", "/2", `{"role":"admin"}`},
			{"POST", "/2/reset-password", `{"new_password":"reset-siti-2026"}`},
			{"DELETE", "/2", ""},
		} {
			wantJSON(t, a.request(req[0], "/api/users"+req[1], req[2], nil), gone.status, gone.body)
		}
	}
	current = auth.User{ID: 9, Role: auth.RoleReader}
	wantJSON(t, a.do("PATCH", "me", `{"display_name":"X"}`, nil), 401, loggedOut)
	if n := a.count("SELECT count(*) FROM users"); n != 2 {
		t.Errorf("%d users, want 2", n)
	}
}

func TestCreateUser(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	const secret = "sementara-dewi-789"
	rec := a.request("POST", "/api/users", credentials("Dewi@Example.com", secret), admin)
	u := decode[user.User](t, rec, 201)
	if u.ID != 3 || u.Email != "dewi@example.com" || u.DisplayName != "dewi" || u.Role != "reader" || !u.PasswordChangeSuggested || u.CreatedAt.IsZero() ||
		rec.Header().Get("Location") != "/api/users/3" {
		t.Errorf("created %+v, Location %q", u, rec.Header().Get("Location"))
	}
	body := rec.Body.String()
	wantJSON(t, a.request("GET", "/api/users/3", "", admin), 200, body)
	wantJSON(t, a.do("POST", "login", credentials("dewi@example.com", secret), nil), 200, `{"user":`+body+`}`)

	u = decode[user.User](t, a.request("POST", "/api/users",
		`{"email":"budi@example.com","password":"12345678","display_name":"  Bude\u0301 S. ","role":"admin"}`, admin), 201)
	if u.DisplayName != "Bud\u00e9 S." || u.Role != "admin" || !u.PasswordChangeSuggested {
		t.Errorf("created %+v", u)
	}
	u = decode[user.User](t, a.request("POST", "/api/users", credentials(strings.Repeat("é", 60)+"@example.com", secret), admin), 201)
	if u.DisplayName != strings.Repeat("é", 50) {
		t.Errorf("default display name %q", u.DisplayName)
	}

	wantJSON(t, a.request("POST", "/api/users", credentials("DEWI@example.COM", secret), admin), 409, duplicate)
	for _, s := range []string{a.log.String(), body} {
		if strings.Contains(s, secret) || strings.Contains(s, "argon2id") {
			t.Error("a password or its hash is in the log or the response")
		}
	}
}

// Accents in an email may be typed in two forms.
func TestEmailWithAccents(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	const typed, stored = "Rene\u0301@example.com", "ren\u00e9@example.com"
	if u := decode[user.User](t, a.request("POST", "/api/users", credentials(typed, password), admin), 201); u.Email != stored || u.DisplayName != "ren\u00e9" {
		t.Errorf("created %+q %+q", u.Email, u.DisplayName)
	}
	wantJSON(t, a.request("POST", "/api/users", credentials(stored, password), admin), 409, duplicate)
	a.login(typed, password)
	a.login(stored, password)

	// An account from before is stored in the other form.
	a.exec("UPDATE users SET email = 'zoe\u0308@example.com' WHERE id = 2")
	for _, email := range []string{"zoe\u0308@example.com", "ZO\u00cb@example.com"} {
		wantJSON(t, a.request("POST", "/api/users", credentials(email, password), admin), 409, duplicate)
		a.login(email, password)
	}
}

// The rules for new emails do not lock out accounts that exist already.
func TestOldEmailCanStillLogIn(t *testing.T) {
	a := newAPI(t)
	const old = "si\u200bti\u00a0rene\u0301@example.com"
	a.write(func(tx *sql.Tx) error {
		_, err := tx.Exec("UPDATE users SET email = ? WHERE id = 2", old)
		return err
	})
	rec := a.do("POST", "login", `{"email":"`+old+`","password":"`+password+`"}`, nil)
	if rec.Code != 200 {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

func TestValidation(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	const create, update, reset, me = "POST /api/users", "PATCH /api/users/2", "POST /api/users/2/reset-password", "PATCH /api/auth/me"
	long := strings.Repeat("é", 51)
	for _, test := range []struct{ endpoint, body, field string }{
		{create, `{"password":"12345678"}`, "email"},
		{create, credentials("dewi", "12345678"), "email"},
		{create, credentials("Dewi <dewi@example.com>", "12345678"), "email"},
		{create, credentials(strings.Repeat("a", 243)+"@example.com", "12345678"), "email"},
		{create, `{"email":"dewi@example.com"}`, "password"},
		{create, credentials("dewi@example.com", "1234567"), "password"},
		{create, credentials("dewi@example.com", strings.Repeat("é", 129)), "password"},
		{create, `{"email":"dewi@example.com","password":"12345678","display_name":" "}`, "display_name"},
		{create, `{"email":"\u0301@example.com","password":"12345678"}`, "display_name"}, // no usable default
		{create, `{"email":"de\u200bwi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"de\u00a0wi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"dewi@example.com\u202e","password":"12345678"}`, "email"},
		{create, `{"email":"de\u3164wi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"de\u034fwi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"de\u17b4wi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"de\u17b5wi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"dewi\ufe0f@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"de\u0085wi@example.com","password":"12345678"}`, "email"},
		{create, `{"email":"dewi@example.com","password":"12345678","role":"owner"}`, "role"},
		{create, `{"email":"dewi@example.com","password":"12345678","id":7}`, "id"},
		{update, `{}`, "display_name"},
		{update, `{"display_name":" \t\n "}`, "display_name"},
		{update, `{"display_name":"` + long + `"}`, "display_name"},
		{update, `{"display_name":"a\nb"}`, "display_name"},
		{update, `{"display_name":"\u200b\u2060"}`, "display_name"},
		{update, `{"display_name":"Bu\u3164di"}`, "display_name"},
		{update, `{"display_name":"a\u202eb"}`, "display_name"},
		{update, `{"display_name":null}`, "display_name"},
		{update, `{"role":""}`, "role"},
		{update, `{"role":"Admin"}`, "role"},
		{update, `{"email":"x@example.com"}`, "email"},
		{reset, `{}`, "new_password"},
		{reset, `{"new_password":"1234567"}`, "new_password"},
		{reset, `{"new_password":"` + strings.Repeat("é", 129) + `"}`, "new_password"},
		{me, `{}`, "display_name"},
		{me, `{"display_name":""}`, "display_name"},
		{me, `{"display_name":"` + long + `"}`, "display_name"},
		{me, `{"display_name":"X","role":"admin"}`, "role"},
	} {
		method, path, _ := strings.Cut(test.endpoint, " ")
		rec := a.request(method, path, test.body, admin)
		if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"fields":{"`+test.field+`":"`) {
			t.Errorf("%s %.60s: %d %s", test.endpoint, test.body, rec.Code, rec.Body)
		}
	}
	for _, endpoint := range []string{create, update, reset, me} {
		method, path, _ := strings.Cut(endpoint, " ")
		wantStatus(t, a.request(method, path, "{", admin), 400)
		wantStatus(t, a.request(method, path, "", admin), 415)
	}
	wantJSON(t, a.request("GET", "/api/users/2", "", admin), 200, siti)
}

func TestUnknownUser(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	for _, id := range []string{"99", "0", "-1", "abc", "99999999999999999999"} {
		wantJSON(t, a.request("GET", "/api/users/"+id, "", admin), 404, notFound)
		wantJSON(t, a.request("PATCH", "/api/users/"+id, `{"role":"reader"}`, admin), 404, notFound)
		wantJSON(t, a.request("DELETE", "/api/users/"+id, "", admin), 404, notFound)
		wantJSON(t, a.request("POST", "/api/users/"+id+"/reset-password", `{"new_password":"12345678"}`, admin), 404, notFound)
	}
}

func TestUpdateUser(t *testing.T) {
	a := newAPI(t)
	admin, reader := a.admin(), a.login("siti@example.com", password)
	name := strings.Repeat("é", 50)
	renamed := strings.Replace(siti, "Siti Rahma", name, 1)
	wantJSON(t, a.request("PATCH", "/api/users/2", `{"display_name":"  `+name+`\n"}`, admin), 200, renamed)
	promoted := strings.Replace(renamed, `"reader"`, `"admin"`, 1)
	wantJSON(t, a.request("PATCH", "/api/users/2", `{"role":"admin"}`, admin), 200, promoted)
	// The role counts at once for sessions that exist already.
	wantJSON(t, a.request("PATCH", "/api/users/2", `{"display_name":"Siti Rahma","role":"reader"}`, reader), 200, siti)
	wantJSON(t, a.request("GET", "/api/users", "", reader), 403, forbidden)

	mine := strings.Replace(siti, "Siti Rahma", "Siti R.", 1)
	wantJSON(t, a.do("PATCH", "me", `{"display_name":" Siti R. "}`, reader), 200, mine)
	wantJSON(t, a.do("GET", "me", "", reader), 200, mine)
	if a.count("SELECT count(*) FROM users WHERE display_name = 'admin'") != 1 {
		t.Error("updateMe changed another user")
	}
}

func TestListUsers(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	a.exec(`WITH RECURSIVE n(i) AS (SELECT 3 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
		INSERT INTO users (email, password_hash) SELECT 'u' || i || '@example.com', '' FROM n`)
	type page struct {
		Items      []user.User `json:"items"`
		NextCursor *string     `json:"next_cursor"`
	}
	get := func(query string) (ids []int64, next string) {
		t.Helper()
		p := decode[page](t, a.request("GET", "/api/users"+query, "", admin), 200)
		for _, u := range p.Items {
			ids = append(ids, u.ID)
		}
		if p.NextCursor != nil {
			next = *p.NextCursor
		}
		return ids, next
	}
	want := make([]int64, 30)
	for i := range want {
		want[i] = int64(i + 1)
	}
	if ids, next := get(""); !slices.Equal(ids, want[:24]) || next == "" {
		t.Errorf("default page: %v, cursor %q", ids, next)
	}
	first, next := get("?limit=10")
	// Deleting the user the cursor points to leaves no gap.
	a.write(func(tx *sql.Tx) error { return db.DeleteUser(context.Background(), tx, 10) })
	second, next := get("?limit=10&cursor=" + next)
	third, next := get("?limit=10&cursor=" + next)
	// The last page is full: no empty page follows.
	if ids := slices.Concat(first, second, third); !slices.Equal(ids, want) || next != "" {
		t.Errorf("pages %v, then %q", ids, next)
	}

	for _, limit := range []string{"0", "-1", "101", "99999999999999999999"} {
		wantStatus(t, a.request("GET", "/api/users?limit="+limit, "", admin), 422)
	}
	encode := base64.RawURLEncoding.EncodeToString
	for _, query := range []string{
		"limit=x", "limit=%zz", "cursor=!", "cursor=" + encode([]byte("users:x")), "cursor=" + encode([]byte("users:+1")),
		"cursor=" + encode([]byte("books:1")), "cursor=" + strings.Repeat("A", 600),
	} {
		wantStatus(t, a.request("GET", "/api/users?"+query, "", admin), 400)
	}
}

func TestResetPassword(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	reader, other := a.login("siti@example.com", password), a.login("siti@example.com", password)
	a.exec("UPDATE users SET password_change_suggested = (id = 1)") // both must change
	const secret = "reset-siti-2026"
	wantStatus(t, a.request("POST", "/api/users/2/reset-password", `{"new_password":"`+secret+`"}`, admin), 204)
	for _, c := range []*http.Cookie{reader, other} {
		wantJSON(t, a.do("GET", "me", "", c), 401, loggedOut)
	}
	wantStatus(t, a.do("POST", "login", credentials("siti@example.com", password), nil), 401)
	sitiNow := a.login("siti@example.com", secret)
	wantJSON(t, a.do("GET", "me", "", sitiNow), 200, siti)

	// Own password: the advice ends, and so do all sessions, even the current one.
	wantStatus(t, a.request("POST", "/api/users/1/reset-password", `{"new_password":"`+secret+`"}`, admin), 204)
	wantJSON(t, a.do("GET", "me", "", admin), 401, loggedOut)
	if u := decode[user.User](t, a.do("GET", "me", "", a.login("admin@example.com", secret)), 200); u.PasswordChangeSuggested {
		t.Error("admins are advised to change a password they chose themselves")
	}
	wantJSON(t, a.do("GET", "me", "", sitiNow), 200, siti) // not touched by it
	if strings.Contains(a.log.String(), secret) {
		t.Error("the password is in the log")
	}
}

// Many resets at once must not keep a login waiting until all are done.
func TestResetsDoNotBlockLogin(t *testing.T) {
	a := newAPIWith(t, dbtest.NewFile(t))
	admin := a.admin()
	const resets = 20
	var done atomic.Int32
	third := make(chan struct{})
	var wg sync.WaitGroup
	for range resets {
		wg.Go(func() {
			wantStatus(t, a.request("POST", "/api/users/2/reset-password", `{"new_password":"reset-siti-2026"}`, admin), 204)
			if done.Add(1) == 3 {
				close(third)
			}
		})
	}
	<-third // the others are waiting by now
	a.login("admin@example.com", password)
	if n := done.Load(); n > resets/2 {
		t.Errorf("the login waited for %d of %d resets", n, resets)
	}
	wg.Wait()
}

func TestLastAdmin(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	wantJSON(t, a.request("DELETE", "/api/users/1", "", admin), 409, lastAdmin)
	wantJSON(t, a.request("PATCH", "/api/users/1", `{"display_name":"X","role":"reader"}`, admin), 409, lastAdmin)
	u := decode[user.User](t, a.request("PATCH", "/api/users/1", `{"role":"admin"}`, admin), 200)
	if u.DisplayName != "admin" || u.Role != "admin" {
		t.Errorf("updated %+v", u)
	}
	// With a second admin, both are possible, also for oneself.
	wantStatus(t, a.request("PATCH", "/api/users/2", `{"role":"admin"}`, admin), 200)
	wantStatus(t, a.request("PATCH", "/api/users/1", `{"role":"reader"}`, admin), 200)
	wantJSON(t, a.request("GET", "/api/users/1", "", admin), 403, forbidden)
	siti := a.login("siti@example.com", password)
	wantJSON(t, a.request("DELETE", "/api/users/2", "", siti), 409, lastAdmin)
	wantStatus(t, a.request("DELETE", "/api/users/1", "", siti), 204)
}

// Admins who remove themselves or each other at the same time leave one admin.
func TestLastAdminConcurrently(t *testing.T) {
	const admins = 6
	for name, target := range map[string]func(i int) int{
		"oneself":  func(i int) int { return i + 1 },
		"the next": func(i int) int { return (i+1)%admins + 1 },
	} {
		t.Run(name, func(t *testing.T) {
			a := newAPIWith(t, dbtest.NewFile(t))
			for id := 3; id <= admins; id++ {
				a.exec(fmt.Sprintf(`INSERT INTO users (id, email, password_hash) SELECT %d, 'a%[1]d@example.com', password_hash FROM users WHERE id = 1`, id))
			}
			a.exec("UPDATE users SET role = 'admin'")
			cookies := []*http.Cookie{a.admin(), a.login("siti@example.com", password)}
			for id := 3; id <= admins; id++ {
				cookies = append(cookies, a.login(fmt.Sprintf("a%d@example.com", id), password))
			}
			start := make(chan struct{})
			var wg sync.WaitGroup
			for i, cookie := range cookies {
				wg.Go(func() {
					<-start
					path := fmt.Sprintf("/api/users/%d", target(i))
					if i%2 == 0 {
						a.request("DELETE", path, "", cookie)
					} else {
						a.request("PATCH", path, `{"role":"reader"}`, cookie)
					}
				})
			}
			close(start)
			wg.Wait()
			if a.count("SELECT count(*) FROM users WHERE role = 'admin'") < 1 {
				t.Error("no admin is left")
			}
		})
	}
}

func TestConcurrentCreate(t *testing.T) {
	a := newAPIWith(t, dbtest.NewFile(t))
	admin := a.admin()
	var created, refused atomic.Int32
	var wg sync.WaitGroup
	for _, email := range []string{"dewi@example.com", "Dewi@example.com", "DEWI@EXAMPLE.COM"} {
		wg.Go(func() {
			switch rec := a.request("POST", "/api/users", credentials(email, "sementara-dewi-789"), admin); rec.Code {
			case 201:
				created.Add(1)
			case 409:
				refused.Add(1)
			}
		})
	}
	wg.Wait()
	if created.Load() != 1 || refused.Load() != 2 {
		t.Errorf("%d created, %d refused", created.Load(), refused.Load())
	}
}

// Deleting a user deletes all their data, public annotations included, and
// nothing else.
func TestDeleteUser(t *testing.T) {
	ctx := context.Background()
	a := newAPI(t)
	admin, reader := a.admin(), a.login("siti@example.com", password)
	a.write(func(tx *sql.Tx) error {
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := tx.ExecContext(ctx, query, args...); err != nil {
				t.Fatal(err)
			}
		}
		index := func(fts *db.FTS, id int) {
			t.Helper()
			if err := fts.Insert(ctx, tx, int64(id)); err != nil {
				t.Fatal(err)
			}
		}
		exec("INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count) VALUES (1, 'Buku', 'k', 1, 's', 9)")
		index(&db.BooksFTS, 1)
		for u := 1; u <= 2; u++ {
			exec("INSERT INTO reading_progress (user_id, book_id, client_updated_at) VALUES (?, 1, CURRENT_TIMESTAMP)", u)
			exec("INSERT INTO bookmarks (user_id, book_id, page) VALUES (?, 1, 1)", u)
			for public := range 2 {
				id := 10*u + public
				exec("INSERT INTO shelves (id, user_id, name, is_public) VALUES (?1, ?2, 'Rak ' || ?1, ?3)", id, u, public)
				exec("INSERT INTO shelf_books (shelf_id, book_id) VALUES (?, 1)", id)
				exec("INSERT INTO highlights (id, user_id, book_id, page, quote, rects, is_public) VALUES (?, ?, 1, 1, 'kutipan', '[]', ?)", id, u, public)
				index(&db.HighlightsFTS, id)
				exec("INSERT INTO notes (id, user_id, book_id, highlight_id, page, body) VALUES (?1, ?2, 1, ?1, 1, 'catatan')", id, u)
				index(&db.NotesFTS, id)
				exec("INSERT INTO notes (id, user_id, book_id, page, body, is_public) VALUES (?, ?, 1, 1, 'halaman', ?)", 100+id, u, public)
				index(&db.NotesFTS, 100+id)
			}
		}
		return nil
	})
	rows := map[string]int{"sessions": 1, "reading_progress": 1, "bookmarks": 1, "shelves": 2, "highlights": 2, "notes": 4}
	for table, n := range rows {
		if got := a.count("SELECT count(*) FROM " + table + " WHERE user_id = 2"); got != n {
			t.Fatalf("test data: %d %s, want %d", got, table, n)
		}
	}

	wantStatus(t, a.request("DELETE", "/api/users/2", "", admin), 204)

	for table, n := range rows {
		if got := a.count("SELECT count(*) FROM " + table + " WHERE user_id = 2"); got != 0 {
			t.Errorf("%d %s of the deleted user are left", got, table)
		}
		if got := a.count("SELECT count(*) FROM " + table); got != n {
			t.Errorf("%d %s are left, want the %d of the other user", got, table, n)
		}
	}
	for query, n := range map[string]int{
		"shelf_books": 2,
		"books":       1,
		"highlights_fts WHERE highlights_fts MATCH 'kutipan'":  2,
		"notes_fts WHERE notes_fts MATCH 'catatan OR halaman'": 4,
	} {
		if got := a.count("SELECT count(*) FROM " + query); got != n {
			t.Errorf("%s: %d, want %d", query, got, n)
		}
	}
	dbtest.CheckFTS(t, a.d.DB)
	wantJSON(t, a.do("GET", "me", "", reader), 401, loggedOut)
	wantStatus(t, a.do("POST", "login", credentials("siti@example.com", password), nil), 401)
	wantJSON(t, a.request("DELETE", "/api/users/2", "", admin), 404, notFound)
	wantStatus(t, a.request("POST", "/api/users", credentials("siti@example.com", "sementara-siti-789"), admin), 201)
}
