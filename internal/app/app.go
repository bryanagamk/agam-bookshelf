// Package app defines Deps, the bundle of shared dependencies handed to every
// feature package's Register function:
//
//	func Register(r chi.Router, d *app.Deps)
//
// Passing one struct means adding a dependency never changes the signatures
// of server.New, routes.go or any Register function.
//
// It is a leaf-ish package: it may import infrastructure packages
// (internal/db, internal/storage, internal/auth, internal/config) but never
// feature packages or internal/server. Infrastructure packages referenced by
// Deps must themselves never import feature packages (e.g. internal/auth must
// not import internal/user); depend on small interfaces instead, otherwise
// feature -> app -> infra -> feature becomes an import cycle.
package app

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// Pinger is a cheap health check of the database.
type Pinger interface {
	Ping(ctx context.Context) error
}

// Deps holds shared dependencies. Fields are added by the tickets that create
// them.
//
// Only add fields (never remove/rename them in a feature PR) to keep
// parallel work conflict-free.
type Deps struct {
	// Config is the validated configuration (AB-004).
	Config *config.Config

	// Logger writes structured logs; use the *Context methods so lines carry
	// the request id. server.New replaces nil with slog.Default().
	Logger *slog.Logger

	// Version is the build version reported by /healthz.
	Version string

	// Authenticate puts the auth.User into the context of /api requests. Nil
	// means nobody is authenticated, so auth.RequireRole answers 401.
	Authenticate func(http.Handler) http.Handler

	// Auth checks passwords and manages sessions (AB-013).
	Auth *auth.Service

	// DBPinger is used by /healthz; nil is reported as an unavailable database.
	// It is an interface so that tests can simulate a failure.
	DBPinger Pinger

	// Storage holds PDFs and covers (AB-005).
	Storage storage.Storage

	// DB is the SQLite database (AB-003).
	DB *db.DB
}
