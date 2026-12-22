// Package server assembles the HTTP handler for the whole application:
// feature routes (see routes.go), the /api JSON 404 and the embedded SPA.
package server

import (
	"io/fs"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// New builds the root router. spa must contain index.html at its root; d is
// passed unchanged to every feature package's Register function.
//
// Cross-cutting middleware (request id, logging, recover, auth) is added by
// AB-004 here, before the routes are registered.
func New(spa fs.FS, d *app.Deps) http.Handler {
	if d == nil {
		d = &app.Deps{}
	}
	r := chi.NewRouter()

	r.Route("/api", func(api chi.Router) {
		registerAPIRoutes(api, d)
		api.NotFound(apiNotFound)
		api.MethodNotAllowed(apiMethodNotAllowed)
	})

	registerRootRoutes(r, d)

	// Everything else is the SPA (client-side routing).
	r.Handle("/*", spaHandler(spa))
	return r
}

func apiNotFound(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, http.StatusNotFound, "not_found", "no API route for "+r.Method+" "+r.URL.Path)
}

func apiMethodNotAllowed(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method "+r.Method+" is not allowed for "+r.URL.Path)
}
