//go:build dev

package server

import (
	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// registerLocalStorage serves the presigned URLs of storage.LocalFS.
func registerLocalStorage(r chi.Router, d *app.Deps) {
	if l, ok := d.Storage.(*storage.LocalFS); ok {
		r.Handle(storage.LocalFSPath+"/*", l.Handler())
	}
}
