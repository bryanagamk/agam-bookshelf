//go:build dev

package auth

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const devUserHeader = "X-Dev-User"

// relaxCookie makes the cookie work on http://localhost, where Safari drops
// Secure cookies.
func relaxCookie(c *http.Cookie) { c.Secure = false } //nolint:gosec // G124: dev builds listen on localhost only

// DevStub returns a middleware that trusts the header
// `X-Dev-User: <id>:<role>`, e.g. `1:admin`. Without the header the request
// stays unauthenticated; a malformed header is a 400.
func DevStub() func(http.Handler) http.Handler { return devStubMiddleware }

func devStubMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get(devUserHeader)
		if header == "" {
			next.ServeHTTP(w, r)
			return
		}
		u, ok := parseDevUser(header)
		if !ok {
			httpx.WriteError(w, http.StatusBadRequest, "bad_request", devUserHeader+" harus berformat <id>:<role>, mis. 1:admin.")
			return
		}
		next.ServeHTTP(w, r.WithContext(WithUser(r.Context(), u)))
	})
}

func parseDevUser(s string) (User, bool) {
	id, role, ok := strings.Cut(strings.TrimSpace(s), ":")
	if !ok {
		return User{}, false
	}
	n, err := strconv.ParseInt(id, 10, 64)
	if err != nil || n < 1 || !Role(role).Valid() {
		return User{}, false
	}
	return User{ID: n, Role: Role(role)}, true
}
