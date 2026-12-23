package auth

import (
	"context"
	"fmt"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// Lock (PRD D24): maxFailures wrong passwords of one client within lockTime lock
// it for lockTime. The same numbers apply to password changes of one user.
const (
	maxFailures   = 5
	lockTime      = 15 * time.Minute
	sweepInterval = time.Minute
)

// LockedError reports that the client gave too many wrong passwords and may not
// try again for a while.
type LockedError struct{ RetryAfter time.Duration }

func (e *LockedError) Error() string {
	return fmt.Sprintf("too many wrong passwords, locked for %s", e.RetryAfter)
}

// ClientIP returns the address the login lock counts by: the right-most entry of
// X-Forwarded-For, which the trusted proxy appended. Everything to the left of
// it comes from the client and may be forged. Without a usable header (local
// development) it is the TCP peer.
func ClientIP(r *http.Request) netip.Addr {
	if values := r.Header.Values("X-Forwarded-For"); len(values) > 0 {
		last := values[len(values)-1]
		if ip, ok := parseIP(last[strings.LastIndexByte(last, ',')+1:]); ok {
			return ip
		}
	}
	ip, _ := parseIP(r.RemoteAddr)
	return ip
}

// parseIP accepts an address with or without a port.
func parseIP(s string) (netip.Addr, bool) {
	s = strings.TrimSpace(s)
	ip, err := netip.ParseAddr(s)
	if err != nil {
		ap, err := netip.ParseAddrPort(s)
		if err != nil {
			return netip.Addr{}, false
		}
		ip = ap.Addr()
	}
	return ip.Unmap().WithZone(""), true
}

// limiter runs password checks of one client one after the other and locks the
// client after repeated failures. A client is whatever K identifies: a network
// for logins, a user for password changes. It is kept in memory: a restart
// forgets the failures.
type limiter[K comparable] struct {
	now     func() time.Time
	mu      sync.Mutex // guards the fields below and in client, except turn
	clients map[K]*client
	swept   time.Time
}

type client struct {
	turn        chan struct{} // held during an attempt
	users       int           // attempts that hold or wait for turn
	failures    []time.Time   // within the last lockTime, oldest first
	lockedUntil time.Time
}

func newLimiter[K comparable](now func() time.Time) *limiter[K] {
	return &limiter[K]{now: now, clients: map[K]*client{}}
}

// clientKey groups IPv6 addresses by /64: one customer usually gets at least
// that many, and could otherwise use a new address for every guess.
func clientKey(ip netip.Addr) netip.Prefix {
	bits := ip.BitLen()
	if ip.Is6() {
		bits = 64
	}
	p, _ := ip.Prefix(bits)
	return p
}

// locked returns a *LockedError while the client is locked.
func (l *limiter[K]) locked(key K) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if c := l.clients[key]; c != nil {
		return c.lock(l.now())
	}
	return nil
}

func (c *client) lock(now time.Time) error {
	if left := c.lockedUntil.Sub(now); left > 0 {
		return &LockedError{RetryAfter: left}
	}
	return nil
}

// begin starts an attempt; call done with its outcome. Attempts of one client
// run one after the other, so parallel requests cannot get more guesses than
// the limit. done reports whether this failure locked the client.
func (l *limiter[K]) begin(ctx context.Context, key K) (done func(failed bool) (locked bool), err error) {
	l.mu.Lock()
	l.sweep()
	c := l.clients[key]
	if c == nil {
		c = &client{turn: make(chan struct{}, 1)}
		l.clients[key] = c
	}
	c.users++
	l.mu.Unlock()

	select {
	case c.turn <- struct{}{}:
	case <-ctx.Done():
		l.mu.Lock()
		defer l.mu.Unlock()
		c.users--
		return nil, ctx.Err()
	}
	done = func(failed bool) (locked bool) {
		l.mu.Lock()
		defer l.mu.Unlock()
		if failed {
			now := l.now()
			c.forget(now)
			if c.failures = append(c.failures, now); len(c.failures) >= maxFailures {
				c.failures, c.lockedUntil, locked = nil, now.Add(lockTime), true
			}
		}
		c.users--
		<-c.turn
		return locked
	}
	l.mu.Lock()
	err = c.lock(l.now())
	l.mu.Unlock()
	if err != nil {
		done(false)
		return nil, err
	}
	return done, nil
}

// reset forgets the failures of a client. Call it during an attempt.
func (l *limiter[K]) reset(key K) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.clients[key].failures = nil
}

// forget drops the failures that no longer count.
func (c *client) forget(now time.Time) {
	for len(c.failures) > 0 && now.Sub(c.failures[0]) >= lockTime {
		c.failures = c.failures[1:]
	}
}

// sweep removes clients without a lock or recent failures. A failure costs a
// password hash, which bounds how many entries there can be between sweeps.
func (l *limiter[K]) sweep() {
	now := l.now()
	if now.Sub(l.swept) < sweepInterval {
		return
	}
	l.swept = now
	for key, c := range l.clients {
		if c.forget(now); c.users == 0 && len(c.failures) == 0 && c.lock(now) == nil {
			delete(l.clients, key)
		}
	}
}
