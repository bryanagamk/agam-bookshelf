// Package server assembles the HTTP handler for the whole application:
// feature routes (see routes.go), the /api JSON 404 and the embedded SPA.
package server

import (
	"io/fs"
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// New builds the root router. spa must contain index.html at its root; d is
// passed to every feature package's Register function.
//
// Every request gets a request id, an access log line and panic recovery, every
// response the security headers (headers.go). Requests that change data must come
// from APP_BASE_URL (origin.go).
//
// d.Authenticate applies to /api only (OPDS uses Basic Auth, the SPA is public).
func New(spa fs.FS, d *app.Deps) http.Handler {
	return newRouter(spa, d, registerAPIRoutes)
}

func newRouter(spa fs.FS, d *app.Deps, registerAPI func(chi.Router, *app.Deps)) http.Handler {
	if d == nil {
		d = &app.Deps{}
	}
	if d.Logger == nil {
		withLogger := *d
		withLogger.Logger = slog.Default()
		d = &withLogger
	}
	r := chi.NewRouter()
	r.Use(securityHeaders(d))
	r.Use(requestID, accessLog(d.Logger), recoverer(d.Logger))
	r.Use(checkOrigin(d))

	r.Route("/api", func(api chi.Router) {
		if d.Authenticate != nil {
			api.Use(d.Authenticate)
		}
		registerAPI(api, d)
		api.NotFound(apiNotFound)
		api.MethodNotAllowed(apiMethodNotAllowed)
	})

	r.HandleFunc(healthPath, healthHandler(d, d.Logger))
	registerRootRoutes(r, d)

	// Everything else is the SPA (client-side routing).
	r.Handle("/*", spaHandler(spa, d.Config != nil && d.Config.ServiceWorkerOff))
	return r
}

func apiNotFound(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, http.StatusNotFound, "not_found", "no API route for "+r.Method+" "+r.URL.Path)
}

func apiMethodNotAllowed(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method "+r.Method+" is not allowed for "+r.URL.Path)
}
