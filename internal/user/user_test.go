package user_test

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
	"testing"
	"testing/fstest"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/user"
)

const password = "rahasia-budi-123"

// api is the whole server. The bootstrap admin has id 1; Siti, id 2, is a reader
// with the same password, chosen by an admin.
type api struct {
	t   *testing.T
	d   *app.Deps
	h   http.Handler
	log bytes.Buffer
}

func newAPI(t *testing.T) *api {
	t.Helper()
	return newAPIWith(t, dbtest.New(t))
}

func newAPIWith(t *testing.T, database *db.DB) *api {
	t.Helper()
	a := &api{t: t}
	log := server.NewLogger(&a.log)
	cfg := &config.Config{AdminEmail: "Admin@Example.com", AdminPassword: password}
	service := auth.New(database, "secret", log)
	if err := user.Bootstrap(context.Background(), database, service, cfg, log); err != nil {
		t.Fatal(err)
	}
	a.d = &app.Deps{Config: cfg, Logger: log, Auth: service, Authenticate: service.Authenticate, DB: database}
	a.exec(`INSERT INTO users (email, display_name, password_hash, password_change_suggested, created_at)
		SELECT 'siti@example.com', 'Siti Rahma', password_hash, 1, '2026-12-03 10:30:00' FROM users`)
	a.h = server.New(fstest.MapFS{"index.html": {}}, a.d)
	return a
}

func (a *api) exec(query string) {
	a.t.Helper()
	a.write(func(tx *sql.Tx) error {
		_, err := tx.Exec(query)
		return err
	})
}

func (a *api) write(fn func(*sql.Tx) error) {
	a.t.Helper()
	if err := a.d.DB.Write(context.Background(), fn); err != nil {
		a.t.Fatal(err)
	}
}

func (a *api) do(method, path, body string, cookie *http.Cookie, header ...string) *httptest.ResponseRecorder {
	return a.request(method, "/api/auth/"+path, body, cookie, header...)
}

func (a *api) request(method, path, body string, cookie *http.Cookie, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		r.AddCookie(cookie)
	}
	for i := 0; i < len(header); i += 2 {
		r.Header.Add(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	return rec
}

func credentials(email, password string) string {
	return fmt.Sprintf(`{"email":%q,"password":%q}`, email, password)
}

func (a *api) login(email, password string) *http.Cookie {
	a.t.Helper()
	rec := a.do("POST", "login", credentials(email, password), nil)
	if rec.Code != 200 {
		a.t.Fatalf("login %s: %d %s", email, rec.Code, rec.Body)
	}
	return rec.Result().Cookies()[0]
}

func wantJSON(t *testing.T, rec *httptest.ResponseRecorder, status int, want string) {
	t.Helper()
	var got, expected any
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != status || !reflect.DeepEqual(got, expected) {
		t.Errorf("got %d %s, want %d %s", rec.Code, rec.Body, status, want)
	}
}

const siti = `{"id":2,"email":"siti@example.com","display_name":"Siti Rahma","role":"reader",
	"password_change_suggested":true,"created_at":"2026-12-03T10:30:00Z"}`

func TestLoginMeLogout(t *testing.T) {
	a := newAPI(t)
	rec := a.do("POST", "login", credentials("Siti@example.com", password), nil)
	wantJSON(t, rec, 200, `{"user":`+siti+`}`)
	cookie := rec.Result().Cookies()[0]

	rec = a.do("GET", "me", "", cookie)
	wantJSON(t, rec, 200, siti)
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("the profile may be cached")
	}

	for _, c := range []*http.Cookie{cookie, cookie, nil} { // idempotent
		rec = a.do("POST", "logout", "", c)
		if rec.Code != 204 || !strings.HasPrefix(rec.Header().Get("Set-Cookie"), "ab_session=; Path=/; Max-Age=0; HttpOnly") {
			t.Errorf("logout: %d %v", rec.Code, rec.Header())
		}
	}
	wantJSON(t, a.do("GET", "me", "", cookie), 401, `{"error":{"code":"unauthorized","message":"Silakan login terlebih dahulu."}}`)
}

func TestLoginErrors(t *testing.T) {
	a := newAPI(t)
	const wrong = `{"error":{"code":"invalid_credentials","message":"Email atau password salah."}}`
	for _, email := range []string{"siti@example.com", "nobody@example.com"} {
		wantJSON(t, a.do("POST", "login", credentials(email, "wrong"), nil), 401, wrong)
	}
	for body, field := range map[string]string{
		`{}`:                                     "email",
		credentials("siti", "x"):                 "email",
		credentials("Siti <s@example.com>", "x"): "email",
		credentials(strings.Repeat("a", 250)+"@example.com", "x"): "email",
		credentials("siti@example.com", ""):                       "password",
		credentials("siti@example.com", strings.Repeat("é", 129)): "password",
	} {
		rec := a.do("POST", "login", body, nil)
		if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"validation_failed"`) || !strings.Contains(rec.Body.String(), `"`+field+`":"`) {
			t.Errorf("%.60s: %d %s", body, rec.Code, rec.Body)
		}
	}
	if rec := a.do("POST", "login", "{", nil); rec.Code != 400 {
		t.Errorf("bad JSON: %d", rec.Code)
	}
	if rec := a.do("POST", "login", "", nil); rec.Code != 415 {
		t.Errorf("no JSON: %d", rec.Code)
	}
	// Only the two wrong passwords count as failures.
	a.login("siti@example.com", password)
}

// A client cannot escape the lock by forging X-Forwarded-For: the proxy appends
// the real address on the right.
func TestForgedXFFDoesNotBypassLock(t *testing.T) {
	a := newAPI(t)
	forged := func(i int) []string {
		if i%2 == 0 { // the proxy may also add a header line of its own
			return []string{"X-Forwarded-For", fmt.Sprintf("10.0.0.%d", i), "X-Forwarded-For", "203.0.113.7"}
		}
		return []string{"X-Forwarded-For", fmt.Sprintf("1.2.3.%d, 9.9.9.%d, 203.0.113.7", i, i)}
	}
	for i := range 5 {
		if rec := a.do("POST", "login", credentials("siti@example.com", "wrong"), nil, forged(i)...); rec.Code != 401 {
			t.Fatalf("attempt %d: %d", i+1, rec.Code)
		}
	}
	// The correct password and even an invalid body are refused now.
	for i, body := range []string{credentials("siti@example.com", password), "{"} {
		rec := a.do("POST", "login", body, nil, forged(100+i)...)
		if rec.Code != 429 || rec.Header().Get("Set-Cookie") != "" {
			t.Fatalf("locked: %d %s", rec.Code, rec.Body)
		}
		var retry int
		if _, err := fmt.Sscan(rec.Header().Get("Retry-After"), &retry); err != nil || retry < 890 || retry > 900 {
			t.Errorf("Retry-After = %q", rec.Header().Get("Retry-After"))
		}
		wantJSON(t, rec, 429, fmt.Sprintf(`{"error":{"code":"rate_limited",
			"message":"Terlalu banyak percobaan login. Coba lagi dalam 15 menit.","details":{"retry_after_seconds":%d}}}`, retry))
	}
	// Naming the locked address does not lock out somebody else.
	if rec := a.do("POST", "login", credentials("siti@example.com", password), nil, "X-Forwarded-For", "203.0.113.7, 198.51.100.1"); rec.Code != 200 {
		t.Errorf("another client: %d", rec.Code)
	}
}

func TestChangePassword(t *testing.T) {
	a := newAPI(t)
	cookie, other := a.login("siti@example.com", password), a.login("siti@example.com", password)
	change := func(current, next string) *httptest.ResponseRecorder {
		return a.do("PATCH", "me/password", fmt.Sprintf(`{"current_password":%q,"new_password":%q}`, current, next), cookie)
	}
	wantJSON(t, change("wrong", "lebih-rahasia-456"), 422, `{"error":{"code":"validation_failed","message":"Beberapa field tidak valid.",
		"details":{"fields":{"current_password":"password saat ini salah"}}}}`)
	for _, next := range []string{"", "1234567", strings.Repeat("x", 129)} {
		if rec := change(password, next); rec.Code != 422 || !strings.Contains(rec.Body.String(), `"new_password"`) {
			t.Errorf("new password of %d characters: %d %s", len(next), rec.Code, rec.Body)
		}
	}
	if rec := a.do("PATCH", "me/password", "{}", nil); rec.Code != 401 {
		t.Errorf("not logged in: %d", rec.Code)
	}

	if rec := change(password, "lebih-rahasia-456"); rec.Code != 204 || rec.Body.Len() != 0 {
		t.Fatalf("change: %d %s", rec.Code, rec.Body)
	}
	wantJSON(t, a.do("GET", "me", "", cookie), 200, strings.Replace(siti, "true", "false", 1))
	if rec := a.do("GET", "me", "", other); rec.Code != 401 {
		t.Errorf("other session: %d, want 401", rec.Code)
	}
	a.login("siti@example.com", "lebih-rahasia-456")
	for _, secret := range []string{password, "lebih-rahasia-456", cookie.Value} {
		if strings.Contains(a.log.String(), secret) {
			t.Errorf("%q is in the log", secret)
		}
	}
}

func TestChangePasswordLock(t *testing.T) {
	a := newAPI(t)
	cookie, other := a.login("siti@example.com", password), a.login("siti@example.com", password)
	change := func(current string, cookie *http.Cookie) *httptest.ResponseRecorder {
		return a.do("PATCH", "me/password", fmt.Sprintf(`{"current_password":%q,"new_password":"lebih-rahasia-456"}`, current), cookie)
	}
	for i := range 5 {
		if rec := change("wrong", cookie); rec.Code != 422 {
			t.Fatalf("attempt %d: %d %s", i+1, rec.Code, rec.Body)
		}
	}
	for _, c := range []*http.Cookie{cookie, other} {
		rec := change(password, c)
		var retry int
		if _, err := fmt.Sscan(rec.Header().Get("Retry-After"), &retry); err != nil || retry < 890 || retry > 900 {
			t.Errorf("Retry-After = %q", rec.Header().Get("Retry-After"))
		}
		wantJSON(t, rec, 429, fmt.Sprintf(`{"error":{"code":"rate_limited",
			"message":"Password saat ini terlalu sering salah. Coba lagi dalam 15 menit.","details":{"retry_after_seconds":%d}}}`, retry))
		if rec := a.do("GET", "me", "", c); rec.Code != 200 {
			t.Errorf("the user is logged out: %d", rec.Code)
		}
	}
	a.login("siti@example.com", password) // logins are not locked
}

func TestDeletedUser(t *testing.T) {
	a := newAPI(t)
	cookie := a.login("siti@example.com", password)
	a.write(func(tx *sql.Tx) error { return db.DeleteUser(context.Background(), tx, 2) })
	if rec := a.do("GET", "me", "", cookie); rec.Code != 401 {
		t.Errorf("status %d, want 401", rec.Code)
	}
}

func TestDatabaseFailure(t *testing.T) {
	a := newAPI(t)
	a.exec("ALTER TABLE users RENAME TO gone")
	rec := a.do("POST", "login", credentials("siti@example.com", password), nil)
	wantJSON(t, rec, 500, `{"error":{"code":"internal_error","message":"Terjadi kesalahan pada server."}}`)
	if !strings.Contains(a.log.String(), "no such table") {
		t.Errorf("the reason is not in the log: %s", a.log.String())
	}
}

func TestBootstrap(t *testing.T) {
	ctx := context.Background()
	var log bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&log, nil))
	d := dbtest.New(t)
	service := auth.New(d, "secret", logger)
	long := strings.Repeat("é", 60)
	for _, cfg := range []config.Config{
		{AdminEmail: long + "@Example.com", AdminPassword: "first-password"},
		{AdminEmail: "second@example.com", AdminPassword: "second-password"}, // no effect
	} {
		if err := user.Bootstrap(ctx, d, service, &cfg, logger); err != nil {
			t.Fatal(err)
		}
	}
	var n int
	var email, name, role, hash string
	var advised bool
	if err := d.Read().QueryRowContext(ctx, `SELECT count(*), email, display_name, role, password_hash, password_change_suggested FROM users`).
		Scan(&n, &email, &name, &role, &hash, &advised); err != nil {
		t.Fatal(err)
	}
	if n != 1 || email != long+"@example.com" || name != strings.Repeat("é", 50) || role != "admin" || advised || !strings.HasPrefix(hash, "$argon2id$") {
		t.Errorf("%d users, first: %q %q %q %q advised %v", n, email, name, role, hash, advised)
	}
	if strings.Contains(log.String(), "-password") || strings.Count(log.String(), "created the first admin") != 1 {
		t.Errorf("log: %s", log.String())
	}
}

// Only the creation of the first admin needs a usable ADMIN_EMAIL.
func TestBootstrapEmail(t *testing.T) {
	ctx, log := context.Background(), slog.New(slog.DiscardHandler)
	d := dbtest.New(t)
	service := auth.New(d, "secret", log)
	cfg := &config.Config{AdminEmail: "ad\u200bmin@example.com", AdminPassword: "first-password"}
	if err := user.Bootstrap(ctx, d, service, cfg, log); err == nil || !strings.Contains(err.Error(), "ADMIN_EMAIL") {
		t.Errorf("error %v", err)
	}
	if err := d.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO users (email, password_hash) VALUES ('old@example.com', '')")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := user.Bootstrap(ctx, d, service, cfg, log); err != nil {
		t.Errorf("with a user: %v", err)
	}
}
