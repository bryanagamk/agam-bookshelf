package server

import (
	"net/http"
	"strings"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
)

const cspHeader = "Content-Security-Policy"

// securityHeaders sets the same headers on every response. It must be the
// outermost middleware, so that errors and recovered panics have them too.
func securityHeaders(d *app.Deps) func(http.Handler) http.Handler {
	headers := map[string]string{
		cspHeader:                contentSecurityPolicy(storageOrigin(d)),
		"X-Frame-Options":        "DENY", // frame-ancestors for old browsers
		"X-Content-Type-Options": "nosniff",
		// Not no-referrer: the progress beacon would then send "Origin: null" and
		// be refused.
		"Referrer-Policy":            "strict-origin-when-cross-origin",
		"Cross-Origin-Opener-Policy": "same-origin",
		// The app uses the clipboard and the screen wake lock, so those stay on.
		"Permissions-Policy": "camera=(), display-capture=(), geolocation=(), microphone=(), payment=(), usb=()",
	}
	if d.Config != nil && strings.HasPrefix(d.Config.AppBaseURL, "https://") {
		// One year. No includeSubDomains and no preload: that is a decision for the
		// whole domain, not for this app.
		headers["Strict-Transport-Security"] = "max-age=31536000"
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			for name, value := range headers {
				h.Set(name, value)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// contentSecurityPolicy allows what the SPA uses and nothing else. storage is the
// origin of the presigned URLs, or empty.
func contentSecurityPolicy(storage string) string {
	if storage != "" {
		storage = " " + storage
	}
	return strings.Join([]string{
		"default-src 'none'",
		// WebAssembly: the JPEG 2000 and JBIG2 decoders of pdf.js.
		"script-src 'self' 'wasm-unsafe-eval'",
		"worker-src 'self'",
		"manifest-src 'self'",
		// pdf.js, sonner and the scroll lock of Radix add <style> elements.
		"style-src 'self' 'unsafe-inline'",
		"font-src 'self'",
		// Covers are redirects to the storage; blob: is the preview of a new cover.
		"img-src 'self' blob:" + storage,
		// PDFs are redirects to the storage; uploads go there directly.
		"connect-src 'self'" + storage,
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	}, "; ")
}

// storageOrigin is the origin of the presigned URLs. For R2 that is the endpoint
// itself, because storage.R2 puts the bucket in the path.
func storageOrigin(d *app.Deps) string {
	if d.Config != nil && d.Config.R2.Configured() {
		return d.Config.R2.Endpoint
	}
	return localStorageOrigin(d)
}
