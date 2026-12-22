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

// Deps holds shared dependencies. It is intentionally empty in AB-001.
// Fields are added by the tickets that create them, for example:
//
//   - Config  (AB-004, internal/config)
//   - Logger  (AB-004, *slog.Logger)
//   - Auth    (AB-004, internal/auth)
//   - DB      (AB-003, internal/db)
//   - Storage (AB-005, internal/storage)
//
// Only add fields (never remove/rename them in a feature PR) to keep
// parallel work conflict-free.
type Deps struct{}
