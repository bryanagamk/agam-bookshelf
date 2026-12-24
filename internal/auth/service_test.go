package auth

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/argon2"

	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

var testIP = netip.MustParseAddr("203.0.113.7")

type fixture struct {
	*Service
	*clock
	hashes atomic.Int32 // password hashes computed
	log    bytes.Buffer
}

// newFixture has the users 1 (admin@example.com) and 2 (budi@example.com), both
// with the password "password-1".
func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{clock: newClock()}
	f.Service = New(dbtest.New(t), "secret", slog.New(slog.NewTextHandler(&f.log, nil)))
	f.Service.now = f.clock.now
	f.hasher.derive = func(password, salt []byte, time, memory uint32, threads uint8, n uint32) []byte {
		if time != argonTime || memory != argonMemoryKiB || threads != argonThreads {
			t.Errorf("hash with t=%d m=%d p=%d", time, memory, threads)
		}
		f.hashes.Add(1)
		return argon2.IDKey(password, salt, 1, 8, 1, n) // fast
	}
	hash, err := f.HashPassword(context.Background(), "password-1")
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, `INSERT INTO users (email, password_hash, role, password_change_suggested)
		VALUES ('admin@example.com', ?, 'admin', 0), ('budi@example.com', ?, 'reader', 1)`, hash, hash)
	f.hashes.Store(0)
	return f
}

func (f *fixture) exec(t *testing.T, query string, args ...any) {
	t.Helper()
	if err := f.db.Write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(query, args...)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) count(t *testing.T, query string, args ...any) (n int) {
	t.Helper()
	if err := f.db.Read().QueryRowContext(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func (f *fixture) login(t *testing.T, email string) *http.Cookie {
	t.Helper()
	_, c, err := f.Login(context.Background(), testIP, email, "password-1")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// get sends a request with the cookie through Authenticate. The context is the
// one the handler saw.
func (f *fixture) get(c *http.Cookie) (context.Context, *httptest.ResponseRecorder) {
	var ctx context.Context
	h := f.Authenticate(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { ctx = r.Context() }))
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	if c != nil {
		r.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return ctx, rec
}

func (f *fixture) valid(c *http.Cookie) bool {
	ctx, _ := f.get(c)
	_, ok := CurrentUser(ctx)
	return ok
}

func TestLogin(t *testing.T) {
	f := newFixture(t)
	u, c, err := f.Login(context.Background(), testIP, "Budi@Example.com", "password-1")
	if err != nil || u != (User{2, RoleReader}) {
		t.Fatalf("got %+v, %v", u, err)
	}
	if c.Name != "ab_session" || c.Path != "/" || c.MaxAge != 604800 || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Secure != (DevStub() == nil) {
		t.Errorf("cookie = %v", c)
	}
	if f.count(t, "SELECT count(*) FROM sessions WHERE id LIKE '%'||?||'%'", c.Value) != 0 {
		t.Error("the token itself is in the database")
	}
	if ctx, _ := f.get(c); func() User { u, _ := CurrentUser(ctx); return u }() != u {
		t.Error("the cookie does not authenticate the user")
	}
	for _, c := range []*http.Cookie{nil, {Name: cookieName, Value: "x"}, {Name: cookieName, Value: ""}} {
		if f.valid(c) {
			t.Errorf("cookie %v accepted", c)
		}
	}
}

// Unknown emails must cost the same work, else the response time tells which
// emails exist.
func TestLoginDoesNotRevealEmails(t *testing.T) {
	f := newFixture(t)
	for _, email := range []string{"budi@example.com", "nobody@example.com"} {
		f.hashes.Store(0)
		_, _, err := f.Login(context.Background(), testIP, email, "wrong")
		if !errors.Is(err, ErrInvalidCredentials) || f.hashes.Load() != 1 {
			t.Errorf("%s: %v after %d hashes, want 1", email, err, f.hashes.Load())
		}
	}
}

func TestLoginLock(t *testing.T) {
	f := newFixture(t)
	login := func(password string) error {
		_, _, err := f.Login(context.Background(), testIP, "budi@example.com", password)
		return err
	}
	for range 5 {
		if err := login("wrong-password"); !errors.Is(err, ErrInvalidCredentials) {
			t.Fatal(err)
		}
	}
	wantLocked(t, login("password-1"), 15*time.Minute)
	wantLocked(t, f.CheckLock(testIP), 15*time.Minute)
	if f.hashes.Load() != 5 {
		t.Errorf("%d hashes, want none while locked", f.hashes.Load())
	}
	f.advance(15*time.Minute - time.Second)
	wantLocked(t, login("password-1"), time.Second)
	f.advance(time.Second)
	if err := errors.Join(login("password-1"), f.CheckLock(testIP)); err != nil {
		t.Errorf("after 15 minutes: %v", err)
	}
	if log := f.log.String(); strings.Count(log, "login locked") != 1 || strings.Contains(log, "password-1") || strings.Contains(log, "wrong-password") {
		t.Errorf("log: %s", log)
	}
}

func TestParallelGuessesDoNotBypassLock(t *testing.T) {
	f := newFixture(t)
	var wg sync.WaitGroup
	var guesses atomic.Int32
	for range 50 {
		wg.Go(func() {
			if _, _, err := f.Login(context.Background(), testIP, "budi@example.com", "wrong"); errors.Is(err, ErrInvalidCredentials) {
				guesses.Add(1)
			}
		})
	}
	wg.Wait()
	if guesses.Load() != 5 || f.hashes.Load() != 5 {
		t.Errorf("%d guesses answered, %d hashes, want 5", guesses.Load(), f.hashes.Load())
	}
}

func TestSessionSlides(t *testing.T) {
	f := newFixture(t)
	c := f.login(t, "budi@example.com")
	step := func(d time.Duration, wantCookie bool) {
		t.Helper()
		f.advance(d)
		ctx, rec := f.get(c)
		if _, ok := CurrentUser(ctx); !ok {
			t.Fatalf("session rejected at %s", f.t)
		}
		got := rec.Header().Get("Set-Cookie")
		if (got != "") != wantCookie {
			t.Errorf("at %s: Set-Cookie %q, want one: %v", f.t, got, wantCookie)
		}
		if wantCookie && got != c.String() {
			t.Errorf("Set-Cookie %q, want the same token and attributes %q", got, c)
		}
	}
	step(0, false)
	step(time.Hour-time.Second, false)
	step(time.Second, true)
	step(0, false) // at most once per hour
	step(time.Hour-time.Second, false)
	step(7*24*time.Hour-time.Hour, true) // 7 days minus 1 second after the renewal
	step(7*24*time.Hour-time.Second, true)

	f.advance(7 * 24 * time.Hour)
	if f.valid(c) {
		t.Error("session accepted after 7 days without use")
	}
}

func TestParallelRequestsExtendOnce(t *testing.T) {
	f := newFixture(t)
	c := f.login(t, "budi@example.com")
	f.advance(2 * time.Hour)
	var wg sync.WaitGroup
	var cookies atomic.Int32
	for range 20 {
		wg.Go(func() {
			ctx, rec := f.get(c)
			if _, ok := CurrentUser(ctx); !ok {
				t.Error("rejected")
			}
			if rec.Header().Get("Set-Cookie") != "" {
				cookies.Add(1)
			}
		})
	}
	wg.Wait()
	if cookies.Load() != 1 {
		t.Errorf("%d responses renewed the cookie, want 1", cookies.Load())
	}
}

func TestLogout(t *testing.T) {
	f := newFixture(t)
	c, other := f.login(t, "budi@example.com"), f.login(t, "budi@example.com")
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	r.AddCookie(c)
	for range 2 { // idempotent
		gone, err := f.Logout(r)
		if err != nil || !strings.HasPrefix(gone.String(), "ab_session=; Path=/; Max-Age=0; HttpOnly") {
			t.Fatalf("got %v, %v", gone, err)
		}
	}
	if f.valid(c) || !f.valid(other) {
		t.Error("logout must end exactly this session")
	}
}

func TestChangePassword(t *testing.T) {
	f := newFixture(t)
	c, other, admin := f.login(t, "budi@example.com"), f.login(t, "budi@example.com"), f.login(t, "admin@example.com")
	ctx, _ := f.get(c)
	if err := f.ChangePassword(ctx, "wrong", "password-2"); !errors.Is(err, ErrInvalidCredentials) || !f.valid(other) {
		t.Fatalf("wrong current password: %v", err)
	}
	const advised = "SELECT password_change_suggested FROM users WHERE id = 2"
	if f.count(t, advised) != 1 {
		t.Error("a failed change withdrew the advice")
	}
	if err := f.ChangePassword(ctx, "password-1", "password-2"); err != nil {
		t.Fatal(err)
	}
	if !f.valid(c) || f.valid(other) || !f.valid(admin) {
		t.Errorf("valid: this %v, other %v, other user %v; want true, false, true", f.valid(c), f.valid(other), f.valid(admin))
	}
	if f.count(t, advised) != 0 {
		t.Error("password_change_suggested is still set")
	}
	if _, _, err := f.Login(ctx, testIP, "budi@example.com", "password-1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("old password: %v", err)
	}
	if _, _, err := f.Login(ctx, testIP, "budi@example.com", "password-2"); err != nil {
		t.Errorf("new password: %v", err)
	}
	for _, ctx := range []context.Context{context.Background(), WithUser(context.Background(), User{ID: 99, Role: RoleReader})} {
		if err := f.ChangePassword(ctx, "a", "b"); !errors.Is(err, ErrNoUser) {
			t.Errorf("no such user: %v", err)
		}
	}
}

// All requests of one user to change the password take one place in the queue
// for hashing, so a login of somebody else waits for one of them at most.
func TestPasswordChangesDoNotBlockLogins(t *testing.T) {
	f := newFixture(t)
	ctx, _ := f.get(f.login(t, "budi@example.com"))
	derive := f.hasher.derive
	started, resume := make(chan struct{}, 1), make(chan struct{})
	var longest atomic.Int32
	f.hasher.derive = func(password, salt []byte, time, memory uint32, threads uint8, n uint32) []byte {
		select {
		case started <- struct{}{}:
		default:
		}
		<-resume
		longest.Store(max(longest.Load(), f.hasher.queue.Load())) // one hash at a time gets here
		return derive(password, salt, time, memory, threads, n)
	}
	changing := func() int {
		f.changes.mu.Lock()
		defer f.changes.mu.Unlock()
		if c := f.changes.clients[2]; c != nil {
			return c.users
		}
		return 0
	}

	const n = 50
	changeCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	changes, login := make(chan error, n), make(chan error, 1)
	for range n {
		go func() { changes <- f.ChangePassword(changeCtx, "wrong", "password-2") }()
	}
	<-started
	waitFor(t, "all changes run or wait for their turn", func() bool { return changing() == n })
	go func() {
		_, _, err := f.Login(context.Background(), testIP, "admin@example.com", "password-1")
		login <- err
	}()
	waitFor(t, "the login is in the queue", func() bool { return f.hasher.queue.Load() >= 2 })
	close(resume)
	if err := <-login; err != nil {
		t.Error(err)
	}

	cancel() // requests that give up must not keep their turn
	for range n {
		<-changes
	}
	if got := longest.Load(); got != 2 {
		t.Errorf("up to %d hashes in the queue, want 2: one per user", got)
	}
	if got := changing(); got != 0 {
		t.Errorf("%d changes left behind", got)
	}
	f.advance(lockTime) // the wrong passwords may have locked it
	if err := f.ChangePassword(ctx, "password-1", "password-2"); err != nil {
		t.Errorf("after the flood: %v", err)
	}
}

func TestPasswordChangeLock(t *testing.T) {
	f := newFixture(t)
	c := f.login(t, "budi@example.com")
	ctx, _ := f.get(c)
	adminCtx, _ := f.get(f.login(t, "admin@example.com"))
	wrong := func(ctx context.Context, n int) {
		t.Helper()
		for i := range n {
			if err := f.ChangePassword(ctx, "wrong-password", "password-2"); !errors.Is(err, ErrInvalidCredentials) {
				t.Fatalf("wrong password %d: %v", i+1, err)
			}
		}
	}

	// A success forgets the failures before it.
	wrong(ctx, 4)
	if err := f.ChangePassword(ctx, "password-1", "password-1"); err != nil {
		t.Fatal(err)
	}
	other := f.login(t, "budi@example.com") // after the change, which ends other sessions
	otherCtx, _ := f.get(other)

	// The sessions of a user count together.
	wrong(ctx, 3)
	wrong(otherCtx, 2)
	f.hashes.Store(0)
	for _, ctx := range []context.Context{ctx, otherCtx} {
		for _, current := range []string{"wrong-password", "password-1"} {
			wantLocked(t, f.ChangePassword(ctx, current, "password-2"), 15*time.Minute)
		}
	}
	if n := f.hashes.Load(); n != 0 {
		t.Errorf("%d hashes, want none while locked", n)
	}

	// Nothing else is locked.
	if !f.valid(c) || !f.valid(other) {
		t.Error("the lock ended a session")
	}
	f.login(t, "budi@example.com")
	if err := f.ChangePassword(adminCtx, "password-1", "password-2"); err != nil {
		t.Errorf("another user: %v", err)
	}

	f.advance(15*time.Minute - time.Second)
	wantLocked(t, f.ChangePassword(ctx, "password-1", "password-2"), time.Second)
	f.advance(time.Second)
	if err := f.ChangePassword(ctx, "password-1", "password-2"); err != nil {
		t.Errorf("after 15 minutes: %v", err)
	}
	log := f.log.String()
	if strings.Count(log, "password change locked") != 1 || !strings.Contains(log, "user_id=2") ||
		strings.Contains(log, "password-1") || strings.Contains(log, "wrong-password") {
		t.Errorf("log: %s", log)
	}
}

func TestParallelPasswordChangesDoNotBypassLock(t *testing.T) {
	f := newFixture(t)
	ctx, _ := f.get(f.login(t, "budi@example.com"))
	f.hashes.Store(0)
	var wg sync.WaitGroup
	var guesses, locked atomic.Int32
	for range 50 {
		wg.Go(func() {
			err := f.ChangePassword(ctx, "wrong", "password-2")
			var lock *LockedError
			switch {
			case errors.Is(err, ErrInvalidCredentials):
				guesses.Add(1)
			case errors.As(err, &lock):
				locked.Add(1)
			}
		})
	}
	wg.Wait()
	if guesses.Load() != 5 || locked.Load() != 45 || f.hashes.Load() != 5 {
		t.Errorf("%d guesses answered, %d locked, %d hashes; want 5, 45, 5", guesses.Load(), locked.Load(), f.hashes.Load())
	}
}

// The slow hash runs outside the transaction, so the password can change
// between the check and the write.
func TestPasswordChangedMeanwhile(t *testing.T) {
	f := newFixture(t)
	c := f.login(t, "budi@example.com")
	ctx, _ := f.get(c)
	derive := f.hasher.derive
	f.hasher.derive = func(password, salt []byte, time, memory uint32, threads uint8, n uint32) []byte {
		f.exec(t, "UPDATE users SET password_hash = 'reset by an admin' WHERE id = 2")
		f.exec(t, "DELETE FROM sessions WHERE user_id = 2")
		return derive(password, salt, time, memory, threads, n)
	}
	hash := func() (h string) {
		if err := f.db.Read().QueryRowContext(ctx, "SELECT password_hash FROM users WHERE id = 2").Scan(&h); err != nil {
			t.Fatal(err)
		}
		return h
	}
	old := hash()
	if _, _, err := f.Login(ctx, testIP, "budi@example.com", "password-1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("login: %v", err)
	}
	if n := f.count(t, "SELECT count(*) FROM sessions"); n != 0 {
		t.Errorf("%d sessions started with the old password", n)
	}
	f.exec(t, "UPDATE users SET password_hash = ? WHERE id = 2", old)
	if err := f.ChangePassword(ctx, "password-1", "password-2"); !errors.Is(err, ErrInvalidCredentials) || hash() != "reset by an admin" {
		t.Errorf("change: %v, hash %q", err, hash())
	}
}

func TestCheckUser(t *testing.T) {
	f := newFixture(t)
	for id, want := range map[int64]error{0: ErrNoUser, 2: nil, 99: ErrNoUser} {
		ctx := WithUser(context.Background(), User{ID: id, Role: RoleReader})
		if err := f.db.Write(ctx, func(tx *sql.Tx) error { return CheckUser(ctx, tx) }); !errors.Is(err, want) {
			t.Errorf("user %d: %v, want %v", id, err, want)
		}
	}
}

func TestCleanup(t *testing.T) {
	f := newFixture(t)
	f.login(t, "budi@example.com")
	f.advance(24 * time.Hour)
	c := f.login(t, "budi@example.com")
	f.advance(6 * 24 * time.Hour)
	stop := f.StartCleanup(context.Background())
	defer stop()
	for deadline := time.Now().Add(5 * time.Second); f.count(t, "SELECT count(*) FROM sessions") != 1; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the expired session is still there")
		}
	}
	stop()
	if !f.valid(c) {
		t.Error("a valid session was deleted")
	}
}

func TestDatabaseErrors(t *testing.T) {
	f := newFixture(t)
	c := f.login(t, "budi@example.com")
	f.exec(t, "DROP TABLE sessions")
	if ctx, rec := f.get(c); ctx != nil || rec.Code != http.StatusInternalServerError {
		t.Errorf("handler reached: %v, status %d", ctx != nil, rec.Code)
	}
	if _, _, err := f.Login(context.Background(), testIP, "budi@example.com", "password-1"); err == nil || errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("login: %v", err)
	}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	r.AddCookie(c)
	if _, err := f.Logout(r); err == nil {
		t.Error("logout succeeded")
	}
	if err := f.deleteExpired(context.Background()); err == nil {
		t.Error("cleanup succeeded")
	}
}

// Clients that disconnect are normal and not errors.
func TestClientGoneIsNotAnError(t *testing.T) {
	f := newFixture(t)
	c := f.login(t, "budi@example.com")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", nil)
	r.AddCookie(c)
	r.SetBasicAuth("budi@example.com", "password-1")
	for _, middleware := range []func(http.Handler) http.Handler{f.Authenticate, f.BasicAuth} {
		rec := httptest.NewRecorder()
		middleware(http.NotFoundHandler()).ServeHTTP(rec, r)
		if rec.Code != 499 {
			t.Errorf("status %d, want 499", rec.Code)
		}
	}
	if log := f.log.String(); strings.Contains(log, "ERROR") || strings.Contains(log, "WARN") {
		t.Errorf("log: %s", log)
	}
}

// Accents may be typed in two forms. Accounts from before NormalizeEmail are
// stored as typed, in either, and stay reachable even if there is one of each.
func TestLoginWithAccents(t *testing.T) {
	const composed, decomposed, onlyOld = "ren\u00e9@example.com", "rene\u0301@example.com", "zoe\u0308@example.com"
	f := newFixture(t)
	for _, email := range []string{composed, decomposed, onlyOld} { // ids 3 to 5
		f.exec(t, "INSERT INTO users (email, password_hash) SELECT ?, password_hash FROM users WHERE id = 1", email)
	}
	login := func(email string) (id int64) {
		t.Helper()
		u, _, err := f.Login(context.Background(), testIP, email, "password-1")
		if err != nil {
			t.Errorf("login as %+q: %v", email, err)
		}
		r := httptest.NewRequest(http.MethodGet, "/opds", nil)
		r.SetBasicAuth(email, "password-1")
		f.BasicAuth(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if basic, _ := CurrentUser(r.Context()); basic != u {
				t.Errorf("%+q: Basic Auth %+v, Login %+v", email, basic, u)
			}
		})).ServeHTTP(httptest.NewRecorder(), r)
		return u.ID
	}
	for email, id := range map[string]int64{composed: 3, "REN\u00c9@example.com": 3, "zo\u00eb@example.com": 5, decomposed: 4, "RENE\u0301@Example.com": 4, onlyOld: 5} {
		if got := login(email); got != id {
			t.Errorf("%+q is user %d, want %d", email, got, id)
		}
	}
	f.exec(t, "DELETE FROM users WHERE id = 4")
	if got := login(decomposed); got != 3 {
		t.Errorf("%+q is user %d, want 3", decomposed, got)
	}
}

func TestBasicAuth(t *testing.T) {
	f := newFixture(t)
	var got User
	h := f.BasicAuth(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got, _ = CurrentUser(r.Context()) }))
	request := func(email, password string) *httptest.ResponseRecorder {
		got = User{}
		r := httptest.NewRequest(http.MethodGet, "/opds", nil)
		r.Header.Set("X-Forwarded-For", testIP.String())
		if email != "" {
			r.SetBasicAuth(email, password)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	want401 := func(email, password string) {
		t.Helper()
		rec := request(email, password)
		if rec.Code != 401 || rec.Header().Get("WWW-Authenticate") != `Basic realm="Agam Bookshelf"` || got != (User{}) {
			t.Errorf("%s %s: %d %v, user %+v", email, password, rec.Code, rec.Header(), got)
		}
	}
	for range 10 {
		want401("", "") // readers ask without a password first: not a failure
	}
	for range 3 {
		if rec := request("Budi@example.com", "password-1"); rec.Code != 200 || got != (User{2, RoleReader}) {
			t.Fatalf("status %d, user %+v", rec.Code, got)
		}
	}
	if f.hashes.Load() != 1 {
		t.Errorf("%d hashes for 3 requests, want 1", f.hashes.Load())
	}

	// A new password counts at once.
	hash, err := f.HashPassword(context.Background(), "password-2")
	if err != nil {
		t.Fatal(err)
	}
	f.exec(t, "UPDATE users SET password_hash = ? WHERE id = 2", hash)
	want401("budi@example.com", "password-1") // failure 1
	if rec := request("budi@example.com", "password-2"); rec.Code != 200 {
		t.Errorf("new password: %d", rec.Code)
	}
	for range 4 {
		want401("nobody@example.com", "password-2")
	}
	// The remembered password must not work either, or it could be guessed
	// while locked.
	if rec := request("budi@example.com", "password-2"); rec.Code != 429 || rec.Header().Get("Retry-After") != "900" {
		t.Errorf("locked: %d, Retry-After %q", rec.Code, rec.Header().Get("Retry-After"))
	}
	wantLocked(t, f.CheckLock(testIP), 15*time.Minute) // shared with the web login
}

// While the queue is full everything that needs a hash is refused, for known and
// unknown emails alike. That is no failed attempt and logged only now and then.
func TestFullQueue(t *testing.T) {
	f := newFixture(t)
	ctx, _ := f.get(f.login(t, "budi@example.com"))
	basic := func(email, password string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/opds", nil)
		r.Header.Set("X-Forwarded-For", testIP.String())
		r.SetBasicAuth(email, password)
		rec := httptest.NewRecorder()
		f.BasicAuth(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})).ServeHTTP(rec, r)
		return rec
	}
	if rec := basic("budi@example.com", "password-1"); rec.Code != 200 { // remembered from now on
		t.Fatalf("status %d", rec.Code)
	}

	resume := f.hasher.block(t)
	queued := f.hasher.fill(context.Background(), t, maxQueuedHashes)
	wantBusy := func(what string, err error) {
		t.Helper()
		var busy *BusyError
		if !errors.As(err, &busy) || busy.RetryAfter <= 0 {
			t.Errorf("%s: %v, want busy", what, err)
		}
	}
	for range 2 * maxFailures {
		for _, email := range []string{"budi@example.com", "nobody@example.com"} {
			_, _, err := f.Login(context.Background(), testIP, email, "wrong")
			wantBusy("login as "+email, err)
			rec := basic(email, "wrong")
			if rec.Code != 503 || rec.Header().Get("Retry-After") != "5" || rec.Header().Get("WWW-Authenticate") != "" {
				t.Errorf("Basic Auth as %s: %d %v", email, rec.Code, rec.Header())
			}
		}
		wantBusy("password change", f.ChangePassword(ctx, "wrong", "password-2"))
	}
	_, err := f.HashPassword(context.Background(), "password-2")
	wantBusy("new password", err)
	// E-readers in use need no hash.
	if rec := basic("budi@example.com", "password-1"); rec.Code != 200 {
		t.Errorf("remembered password: %d", rec.Code)
	}
	if log := f.log.String(); strings.Count(log, "too many password checks") != 1 || strings.Contains(log, "ERROR") {
		t.Errorf("log: %s", log)
	}
	f.advance(busyLogInterval)
	for range 3 {
		_, _ = f.HashPassword(context.Background(), "x")
	}
	if n := strings.Count(f.log.String(), "too many password checks"); n != 2 {
		t.Errorf("%d warnings after a minute, want 2", n)
	}

	resume()
	for range maxQueuedHashes {
		if err := <-queued; err != nil {
			t.Errorf("in the queue: %v", err)
		}
	}
	if len(f.logins.clients) != 0 || len(f.changes.clients) != 0 {
		t.Error("refused attempts are remembered")
	}
	// Nothing was counted: four wrong passwords still do not lock.
	for range maxFailures - 1 {
		if _, _, err := f.Login(context.Background(), testIP, "budi@example.com", "wrong"); !errors.Is(err, ErrInvalidCredentials) {
			t.Error(err)
		}
		if err := f.ChangePassword(ctx, "wrong", "password-2"); !errors.Is(err, ErrInvalidCredentials) {
			t.Error(err)
		}
	}
	f.login(t, "budi@example.com")
	if err := f.ChangePassword(ctx, "password-1", "password-2"); err != nil {
		t.Error(err)
	}
}
