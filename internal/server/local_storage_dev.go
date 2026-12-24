//go:build dev

package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// registerLocalStorage serves the presigned URLs of storage.LocalFS.
func registerLocalStorage(r chi.Router, d *app.Deps) {
	if l, ok := d.Storage.(*storage.LocalFS); ok {
		h := l.Handler()
		r.HandleFunc(storage.LocalFSPath+"/*", func(w http.ResponseWriter, r *http.Request) {
			// Like R2, which knows nothing of our policy: it could break the PDF viewer
			// of a browser that opens a file directly.
			w.Header().Set(cspHeader, "frame-ancestors 'none'")
			h.ServeHTTP(w, r)
		})
	}
}

// localStorageOrigin is the origin of the presigned URLs of storage.LocalFS, or
// empty if that is not used.
func localStorageOrigin(d *app.Deps) string {
	if l, ok := d.Storage.(*storage.LocalFS); ok {
		return l.Origin()
	}
	return ""
}
