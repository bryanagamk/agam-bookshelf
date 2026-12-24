//go:build !dev

package server

import (
	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
)

// registerLocalStorage does nothing: LocalFS exists in dev builds only.
func registerLocalStorage(chi.Router, *app.Deps) {}

func localStorageOrigin(*app.Deps) string { return "" }
