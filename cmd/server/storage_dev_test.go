//go:build dev

package main

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// TestDevStorageURLs uses presigned URLs through the whole server, on a port
// other than 8080 and from the origin of the Vite dev server.
func TestDevStorageURLs(t *testing.T) {
	ln := listen(t)
	cfg := &config.Config{
		Port:            ln.Addr().(*net.TCPAddr).Port,
		AppBaseURL:      "http://localhost:5173",
		StorageLocalDir: filepath.Join(t.TempDir(), "storage"),
	}
	log := slog.New(slog.DiscardHandler)
	s, closeStorage, err := openStorage(cfg, log)
	if err != nil {
		t.Fatal(err)
	}
	defer closeStorage()
	spa := fstest.MapFS{"index.html": {Data: []byte("spa")}}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- serve(ctx, ln, server.New(spa, &app.Deps{Config: cfg, Logger: log, Storage: s}), nil, log, time.Second)
	}()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()

	key := storage.UploadPDFKey("0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90")
	put, err := s.PresignPut(ctx, key, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	get, err := s.PresignGet(ctx, key, storage.GetOptions{TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		req    storage.PresignedRequest
		method string
		body   string
		status int
		want   string
	}{
		{put, http.MethodOptions, "", http.StatusNoContent, ""},
		{put, http.MethodPut, "%PDF-1.7", http.StatusOK, ""},
		{get, http.MethodGet, "", http.StatusOK, "%PDF-1.7"},
	} {
		req, err := http.NewRequest(step.method, step.req.URL, strings.NewReader(step.body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", cfg.AppBaseURL)
		for k, v := range step.req.Headers {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != step.status || string(body) != step.want ||
			resp.Header.Get("Access-Control-Allow-Origin") != cfg.AppBaseURL {
			t.Errorf("%s: %d %q %v", step.method, resp.StatusCode, body, resp.Header)
		}
	}
}
