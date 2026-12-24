package server

import (
	"net/http"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// checkOrigin refuses requests that may change data unless they come from a page
// of APP_BASE_URL. SameSite=Lax alone is not enough: it lets every other site
// below our own domain send the session cookie, and it does not protect login.
//
// http.CrossOriginProtection is not used because it is more lenient: it also
// accepts an Origin equal to the Host header, and Sec-Fetch-Site: none.
//
// Browsers put Origin on all these requests. Without it, Sec-Fetch-Site still
// gives a browser away. Clients that send neither (curl, e-readers) carry no
// cookies of a victim and pass.
func checkOrigin(d *app.Deps) func(http.Handler) http.Handler {
	allowed := "" // without a configuration no origin is allowed
	if d.Config != nil {
		allowed = d.Config.AppBaseURL
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if originAllowed(r, allowed) {
				next.ServeHTTP(w, r)
				return
			}
			// With a wrong APP_BASE_URL nobody can log in; this line tells why.
			d.Logger.WarnContext(r.Context(), "request from another origin refused",
				"origin", truncate(r.Header.Get("Origin"), 200), "allowed", allowed)
			httpx.WriteError(w, http.StatusForbidden, "origin_mismatch", "Origin permintaan tidak diizinkan.")
		})
	}
}

func originAllowed(r *http.Request, allowed string) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return len(r.Header.Values("Sec-Fetch-Site")) == 0
	}
	return allowed != "" && len(origins) == 1 && origins[0] == allowed
}

// truncate keeps a header chosen by the client from flooding the log.
func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n] + "..."
	}
	return s
}
