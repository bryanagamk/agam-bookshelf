package auth

import (
	"crypto/hmac"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// basicEntry remembers the last password that BasicAuth accepted for a user, as
// a MAC. It counts only while the stored hash is still the same, so changing
// the password or deleting the user takes effect at once.
type basicEntry struct {
	mac  []byte
	hash string
}

// BasicAuth is the middleware for OPDS readers, which cannot log in with a
// cookie: it requires HTTP Basic Auth with the email and password of the web
// login and puts the user into the context. Failures count for the same lock as
// the web login.
//
// Readers send the password with every request (e.g. for each cover), so an
// accepted one is not hashed again.
func (s *Service) BasicAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		email, password, ok := r.BasicAuth()
		if !ok {
			basicUnauthorized(w)
			return
		}
		mac := s.mac("basic:" + password)
		a, err := s.check(r.Context(), ClientIP(r), email, password, func(a account) bool {
			s.basicMu.Lock()
			defer s.basicMu.Unlock()
			e, ok := s.basic[a.ID]
			return ok && e.hash == a.hash && hmac.Equal(e.mac, mac)
		})
		var locked *LockedError
		var busy *BusyError
		switch {
		case errors.As(err, &locked):
			w.Header().Set("Retry-After", strconv.Itoa(locked.Seconds()))
			http.Error(w, "Terlalu banyak percobaan login.", http.StatusTooManyRequests)
			return
		case errors.As(err, &busy):
			// Not 401: the reader would ask for the password again.
			w.Header().Set("Retry-After", strconv.Itoa(busy.Seconds()))
			http.Error(w, "Server sedang sibuk. Coba lagi sebentar lagi.", http.StatusServiceUnavailable)
			return
		case errors.Is(err, ErrInvalidCredentials):
			basicUnauthorized(w)
			return
		case err != nil:
			httpx.WriteInternalError(w, r, s.log, err)
			return
		}
		s.basicMu.Lock()
		s.basic[a.ID] = basicEntry{mac, a.hash}
		s.basicMu.Unlock()
		next.ServeHTTP(w, r.WithContext(WithUser(r.Context(), a.User)))
	})
}

func basicUnauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Basic realm="Agam Bookshelf"`)
	http.Error(w, "Email atau password salah.", http.StatusUnauthorized)
}

// Seconds is RetryAfter in whole seconds, rounded up, for the Retry-After header.
func (e *LockedError) Seconds() int { return wholeSeconds(e.RetryAfter) }

func wholeSeconds(d time.Duration) int { return int((d + time.Second - 1) / time.Second) }
