package server

import (
	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/achievement"
	"github.com/bryanagamk/agam-bookshelf/internal/annotation"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/book"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/progress"
	"github.com/bryanagamk/agam-bookshelf/internal/review"
	"github.com/bryanagamk/agam-bookshelf/internal/shelf"
	"github.com/bryanagamk/agam-bookshelf/internal/user"
)

// ---------------------------------------------------------------------------
// Central route registration (implementation plan §2.2).
//
// Every feature package exposes:
//
//	func Register(r chi.Router, d *app.Deps)
//
// and owns all of its routing logic (paths, sub-routers, middleware such as
// auth.RequireRole). Shared dependencies (DB, storage, auth, config, …) come
// from d (internal/app); JSON responses/errors use internal/httpx.
//
// The ONLY change an agent makes in this file is adding exactly ONE line for
// its package to one of the two functions below — keep the lines sorted
// alphabetically to minimise merge conflicts.
// ---------------------------------------------------------------------------

// registerAPIRoutes registers JSON API routes. The router passed in is already
// adds "/books" which is served at "/api/books". Unknown /api/* paths return a
// JSON 404 (see server.go).
func registerAPIRoutes(api chi.Router, d *app.Deps) {
	achievement.Register(api, d)
	annotation.Register(api, d)
	book.Register(api, d)
	catalog.Register(api, d)
	progress.Register(api, d)
	review.Register(api, d)
	shelf.Register(api, d)
	user.Register(api, d)
}

// registerRootRoutes registers non-API routes that live at the site root and
// must not fall through to the SPA, e.g. /opds (AB-036). /healthz is in server.go.
func registerRootRoutes(r chi.Router, d *app.Deps) {
	// e.g. opds.Register(r, d)
	registerLocalStorage(r, d)
}
