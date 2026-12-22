//go:build dev

package main

import (
	"log/slog"
	"net"
	"strconv"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

func openLocalStorage(cfg *config.Config, log *slog.Logger) (storage.Storage, func(), error) {
	// Like R2, this is another origin than the SPA, which `make dev` serves at
	// APP_BASE_URL with Vite. The host is the one the server listens on:
	// "localhost" may also be ::1.
	baseURL := "http://" + net.JoinHostPort(listenHost, strconv.Itoa(cfg.Port)) + storage.LocalFSPath
	l, err := storage.NewLocalFS(storage.LocalFSOptions{
		Dir:            cfg.StorageLocalDir,
		BaseURL:        baseURL,
		AllowedOrigins: []string{cfg.AppBaseURL},
	})
	if err != nil {
		return nil, nil, err
	}
	log.Warn("R2 is not configured, storing files in a local directory", "dir", cfg.StorageLocalDir, "url", baseURL)
	return l, func() { _ = l.Close() }, nil
}
