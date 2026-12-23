package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"
)

func TestClientIP(t *testing.T) {
	for _, tt := range []struct {
		name string
		xff  []string
		want string
	}{
		{"no proxy", nil, "192.0.2.1"},
		{"one entry", []string{"203.0.113.7"}, "203.0.113.7"},
		{"forged prefix", []string{"1.2.3.4, 5.6.7.8,203.0.113.7"}, "203.0.113.7"},
		{"forged header line", []string{"1.2.3.4", "203.0.113.7"}, "203.0.113.7"},
		{"port", []string{"1.2.3.4, 203.0.113.7:4711"}, "203.0.113.7"},
		{"IPv6", []string{"1.2.3.4, 2001:db8::1"}, "2001:db8::1"},
		{"IPv6 with port", []string{"[2001:db8::1]:80"}, "2001:db8::1"},
		{"mapped IPv4", []string{"::ffff:203.0.113.7"}, "203.0.113.7"},
		// Never fall back to an entry that the client wrote.
		{"garbage last", []string{"1.2.3.4, unknown"}, "192.0.2.1"},
		{"empty last", []string{"1.2.3.4,"}, "192.0.2.1"},
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil) // from 192.0.2.1:1234
		for _, v := range tt.xff {
			r.Header.Add("X-Forwarded-For", v)
		}
		if got := ClientIP(r).String(); got != tt.want {
			t.Errorf("%s: %s, want %s", tt.name, got, tt.want)
		}
	}
}

// clock is a fake clock.
type clock struct{ t time.Time }

func newClock() *clock                   { return &clock{time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)} }
func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

func attempt(t *testing.T, l *limiter[netip.Prefix], ip string, failed bool) error {
	t.Helper()
	done, err := l.begin(context.Background(), clientKey(netip.MustParseAddr(ip)))
	if err == nil {
		done(failed)
	}
	return err
}

func wantLocked(t *testing.T, err error, left time.Duration) {
	t.Helper()
	var locked *LockedError
	if !errors.As(err, &locked) || locked.RetryAfter != left {
		t.Errorf("err = %v, want locked for %s", err, left)
	}
}

func TestLimiterCountsRecentFailuresOnly(t *testing.T) {
	c := newClock()
	l := newLimiter[netip.Prefix](c.now)
	const ip = "203.0.113.7"
	for range 4 {
		if err := attempt(t, l, ip, true); err != nil {
			t.Fatal(err)
		}
	}
	// A success does not reset the count, otherwise anybody with an account
	// could guess without limit.
	if err := attempt(t, l, ip, false); err != nil {
		t.Fatal(err)
	}
	c.advance(lockTime) // forgets the four
	for range 5 {
		if err := attempt(t, l, ip, true); err != nil {
			t.Fatal(err)
		}
	}
	wantLocked(t, attempt(t, l, ip, false), lockTime)
	if err := attempt(t, l, "203.0.113.8", false); err != nil {
		t.Errorf("another client: %v", err)
	}

	c.advance(lockTime + sweepInterval)
	if err := attempt(t, l, "203.0.113.8", false); err != nil || len(l.clients) != 1 {
		t.Errorf("err %v, %d clients remembered, want 1", err, len(l.clients))
	}
}

func TestLimiterGroupsIPv6(t *testing.T) {
	l := newLimiter[netip.Prefix](newClock().now)
	for _, ip := range []string{"2001:db8::1", "2001:db8::2", "2001:db8::3", "2001:db8::4", "2001:db8::5"} {
		if err := attempt(t, l, ip, true); err != nil {
			t.Fatal(err)
		}
	}
	wantLocked(t, attempt(t, l, "2001:db8::6", false), lockTime)
	if err := attempt(t, l, "2001:db8:0:1::1", false); err != nil {
		t.Errorf("another network: %v", err)
	}
}

func TestLimiterWaitEndsWithRequest(t *testing.T) {
	l := newLimiter[netip.Prefix](newClock().now)
	const ip = "203.0.113.7"
	key := clientKey(netip.MustParseAddr(ip))
	done, err := l.begin(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := l.begin(ctx, key); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
	done(false)
	if err := attempt(t, l, ip, false); err != nil {
		t.Error(err)
	}
}
