package annotation

import (
	"context"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// PRD D24: 30 imports per minute and user, dry runs included.
const (
	importLimit  = 30
	importWindow = time.Minute
)

// rateLimiter allows each user limit requests in any period of length window.
// Refused requests do not count. Its size is bounded by the number of users. It
// is a copy of the one for uploads in package book.
type rateLimiter struct {
	limit  int
	window time.Duration
	now    func() time.Time

	mu       sync.Mutex
	accepted map[int64][]time.Time // by user, oldest first
}

// take counts a request, or returns how long to wait until the next one.
func (l *rateLimiter) take(userID int64) (wait time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	times := l.accepted[userID]
	for len(times) > 0 && now.Sub(times[0]) >= l.window {
		times = times[1:]
	}
	if len(times) >= l.limit {
		wait = l.window - now.Sub(times[0])
	} else {
		times = append(times, now)
	}
	l.accepted[userID] = times
	return wait
}

// middleware must run after auth.RequireRole.
func (l *rateLimiter) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if wait := l.take(userID(r)); wait > 0 {
			seconds := int((wait + time.Second - 1) / time.Second)
			w.Header().Set("Retry-After", strconv.Itoa(seconds))
			httpx.WriteErrorDetails(w, http.StatusTooManyRequests, "rate_limited",
				"Terlalu banyak permintaan. Coba lagi dalam "+strconv.Itoa(seconds)+" detik.", map[string]int{"retry_after_seconds": seconds})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// everybody is the key of the turn that all users share.
const everybody = 0

// turns lets one request per key pass at a time. The others wait, longest first.
type turns struct {
	mu   sync.Mutex
	keys map[int64]chan struct{} // user ids and everybody
}

// acquire waits for the turn. It fails only if ctx is cancelled.
func (t *turns) acquire(ctx context.Context, key int64) (release func(), err error) {
	t.mu.Lock()
	turn := t.keys[key]
	if turn == nil {
		turn = make(chan struct{}, 1)
		t.keys[key] = turn
	}
	t.mu.Unlock()
	select {
	case turn <- struct{}{}:
		return func() { <-turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
