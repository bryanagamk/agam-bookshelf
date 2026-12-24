package user_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

// fillHashQueue keeps the queue for password hashes full for about 3 seconds: one
// hash with expensive parameters runs and the others wait for it. How expensive
// depends on the speed here, which the race detector divides by 20 or more.
func (a *api) fillHashQueue() {
	a.t.Helper()
	start := time.Now()
	if _, err := a.d.Auth.HashPassword(context.Background(), "x"); err != nil {
		a.t.Fatal(err)
	}
	passes := max(4, 2*int64(3*time.Second/time.Since(start))) // a normal hash has 2
	a.exec(fmt.Sprintf(`INSERT INTO users (id, email, password_hash) VALUES (50, 'slow@example.com',
		'$argon2id$v=19$m=19456,t=%d,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc')`, passes))
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	a.t.Cleanup(func() { cancel(); wg.Wait() })
	wg.Go(func() {
		_, _, _ = a.d.Auth.Login(context.Background(), netip.MustParseAddr("203.0.113.99"), "slow@example.com", "x")
	})
	gone, end := context.WithCancel(context.Background())
	end()
	// probe never waits: it gets a free slot in half of the cases, gives up, or is refused.
	probe := func() error { _, err := a.d.Auth.HashPassword(gone, "x"); return err }
	wait := func(what string, condition func() bool) {
		a.t.Helper()
		for deadline := time.Now().Add(30 * time.Second); !condition(); time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				a.t.Fatalf("timeout: %s", what)
			}
		}
	}
	wait("the slow hash runs", func() bool {
		for range 20 {
			if probe() == nil {
				return false
			}
		}
		return true
	})
	var busy *auth.BusyError
	wait("the queue is full", func() bool {
		wg.Go(func() { _, _ = a.d.Auth.HashPassword(ctx, "x") })
		return errors.As(probe(), &busy)
	})
}

// With the queue for password hashes full, every endpoint that needs one answers
// 503 at once, whether the account exists or not, changes nothing and logs no
// error.
func TestServerBusy(t *testing.T) {
	a := newAPIWith(t, dbtest.NewFile(t))
	admin, reader := a.admin(), a.login("siti@example.com", password)
	invited := a.invite(admin, "")
	a.log.Reset()
	a.fillHashQueue()
	hashes := a.count("SELECT count(DISTINCT password_hash) FROM users")
	for _, req := range []struct {
		method, path, body string
		cookie             *http.Cookie
	}{
		{"POST", "/api/auth/login", credentials("siti@example.com", "wrong"), nil},
		{"POST", "/api/auth/login", credentials("nobody@example.com", "wrong"), nil},
		{"PATCH", "/api/auth/me/password", `{"current_password":"wrong","new_password":"lebih-rahasia-456"}`, reader},
		{"POST", "/api/users", credentials("dewi@example.com", "sementara-dewi-789"), admin},
		{"POST", "/api/users/2/reset-password", `{"new_password":"reset-siti-2026"}`, admin},
		{"POST", "/api/invitations/accept", acceptBody(invited.Token, "dewi@example.com"), nil},
	} {
		rec := a.request(req.method, req.path, req.body, req.cookie)
		wantJSON(t, rec, 503, `{"error":{"code":"server_busy","message":"Server sedang sibuk. Coba lagi sebentar lagi.",
			"details":{"retry_after_seconds":5}}}`)
		if got := rec.Header().Get("Retry-After"); got != "5" {
			t.Errorf("%s: Retry-After %q", req.path, got)
		}
	}
	if a.count("SELECT count(*) FROM users") != 3 || a.count("SELECT count(DISTINCT password_hash) FROM users") != hashes {
		t.Error("a refused request changed a user")
	}
	if a.check(invited.Token) != 200 {
		t.Error("the invitation is used up")
	}
	if rec := a.do("GET", "me", "", reader); rec.Code != 200 {
		t.Errorf("the reader is logged out: %d", rec.Code)
	}
	if log := a.log.String(); strings.Contains(log, `"ERROR"`) || strings.Contains(log, `"audit"`) {
		t.Errorf("log: %s", log)
	}
}
