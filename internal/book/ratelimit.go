package book

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// rateLimiter allows each user limit requests in any period of length window.
// Refused requests do not count. Only admins get here, so the map stays small.
type rateLimiter struct {
	limit  int
	window time.Duration
	now    func() time.Time

	mu       sync.Mutex
	accepted map[int64][]time.Time // by user, oldest first
}

func newRateLimiter(limit int, window time.Duration) *rateLimiter {
	return &rateLimiter{limit: limit, window: window, now: time.Now, accepted: map[int64][]time.Time{}}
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
		user, _ := auth.CurrentUser(r.Context())
		if wait := l.take(user.ID); wait > 0 {
			seconds := int((wait + time.Second - 1) / time.Second)
			w.Header().Set("Retry-After", strconv.Itoa(seconds))
			httpx.WriteErrorDetails(w, http.StatusTooManyRequests, "rate_limited",
				"Terlalu banyak permintaan. Coba lagi dalam "+strconv.Itoa(seconds)+" detik.", map[string]int{"retry_after_seconds": seconds})
			return
		}
		next.ServeHTTP(w, r)
	})
}
