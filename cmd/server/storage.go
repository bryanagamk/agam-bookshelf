package main

import (
	"log/slog"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

type storageOpener func(*config.Config, *slog.Logger) (storage.Storage, func(), error)

// openStorage returns the R2 bucket or, in dev builds without R2 keys, a local
// directory. Call the returned function after the last request.
func openStorage(cfg *config.Config, log *slog.Logger) (storage.Storage, func(), error) {
	if !cfg.R2.Configured() {
		return openLocalStorage(cfg, log)
	}
	s, err := storage.NewR2(storage.R2Options{
		Endpoint:        cfg.R2.Endpoint,
		Bucket:          cfg.R2.Bucket,
		AccessKeyID:     cfg.R2.AccessKeyID.Reveal(),
		SecretAccessKey: cfg.R2.SecretAccessKey.Reveal(),
	})
	if err != nil {
		return nil, nil, err
	}
	return s, func() {}, nil
}
