//go:build !dev

package main

import (
	"log/slog"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
)

func TestProductionStorageNeedsR2(t *testing.T) {
	cfg := &config.Config{StorageLocalDir: t.TempDir()}
	if s, _, err := openStorage(cfg, slog.New(slog.DiscardHandler)); err == nil {
		t.Errorf("got %T without R2", s)
	}
}
