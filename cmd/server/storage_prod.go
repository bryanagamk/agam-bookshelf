//go:build !dev

package main

import (
	"errors"
	"log/slog"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// openLocalStorage always fails: production needs R2, which config.Load has
// already checked.
func openLocalStorage(*config.Config, *slog.Logger) (storage.Storage, func(), error) {
	return nil, nil, errors.New("R2 is not configured")
}
