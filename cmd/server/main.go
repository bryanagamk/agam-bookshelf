// Command server runs Agam Bookshelf: the JSON API, OPDS feed and the
// embedded single-page app, all from one binary.
//
// It refuses to start on an invalid configuration (internal/config) and shuts
// down gracefully on SIGTERM/SIGINT. Exit code 0 means a clean shutdown.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strconv"
	"syscall"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/web"
)

// shutdownTimeout is how long in-flight requests may take after SIGTERM. It is
// below the 10 seconds `docker stop` waits before SIGKILL, which leaves time
// to close the database.
const shutdownTimeout = 8 * time.Second

// version is set with -ldflags "-X main.version=$(git describe --tags --always)".
var version string

// database is what main needs from the database handle: a health check, and a
// close that runs after the last request.
type database interface {
	app.Pinger
	io.Closer
}

func main() {
	log := server.NewLogger(os.Stdout)
	slog.SetDefault(log)
	if err := run(context.Background(), log); err != nil {
		var invalid *config.Error
		if errors.As(err, &invalid) {
			log.Error("invalid configuration, refusing to start", "problems", invalid.Problems)
		} else {
			log.Error("server failed", "err", err)
		}
		os.Exit(1)
	}
}

func run(ctx context.Context, log *slog.Logger) error {
	// After the first signal stop() restores the default behaviour, so a second
	// one kills the process at once.
	ctx, stop := signal.NotifyContext(ctx, syscall.SIGTERM, os.Interrupt)
	defer stop()
	context.AfterFunc(ctx, stop)

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	deps := &app.Deps{
		Config:       cfg,
		Logger:       log,
		Version:      buildVersion(),
		Authenticate: auth.DevStub(), // nil in production until AB-013
	}
	if deps.Authenticate != nil {
		log.Warn("development build: the X-Dev-User header is trusted, do not deploy")
	}

	var closeStorage func()
	if deps.Storage, closeStorage, err = openStorage(cfg, log); err != nil {
		return err
	}
	defer closeStorage()

	// AB-003: open the database here and set deps.DBPinger and db. Until then
	// /healthz answers 503.
	var db database

	spa, built := web.FS()
	if !built {
		log.Warn("SPA not built; serving placeholder page (run `make build`)")
	}

	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", net.JoinHostPort(listenHost, strconv.Itoa(cfg.Port)))
	if err != nil {
		return errors.Join(err, closeDB(db))
	}
	log.Info("listening", "addr", ln.Addr().String(), "version", deps.Version)
	return serve(ctx, ln, server.New(spa, deps), db, log, shutdownTimeout)
}

// serve handles requests until ctx is done, then stops accepting connections,
// waits up to timeout for in-flight requests and closes db last. db may be nil.
func serve(ctx context.Context, ln net.Listener, h http.Handler, db database, log *slog.Logger, timeout time.Duration) error {
	srv := &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	failed := make(chan error, 1)
	go func() { failed <- srv.Serve(ln) }()

	select {
	case err := <-failed:
		return errors.Join(fmt.Errorf("serve: %w", err), closeDB(db))
	case <-ctx.Done():
	}

	log.Info("shutting down", "timeout", timeout.String())
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout)
	defer cancel()
	err := srv.Shutdown(shutdownCtx)
	if err != nil {
		// Drop the remaining connections; this cancels their request contexts.
		err = errors.Join(fmt.Errorf("shutdown: %w", err), srv.Close())
	}
	if err = errors.Join(err, closeDB(db)); err != nil {
		return err
	}
	log.Info("shutdown complete")
	return nil
}

func closeDB(db database) error {
	if db == nil {
		return nil
	}
	if err := db.Close(); err != nil {
		return fmt.Errorf("close database: %w", err)
	}
	return nil
}

// buildVersion returns the injected version, else the version Go stamps from
// VCS information, else "dev".
func buildVersion() string {
	if version != "" {
		return version
	}
	if info, ok := debug.ReadBuildInfo(); ok && info.Main.Version != "" && info.Main.Version != "(devel)" {
		return info.Main.Version
	}
	return "dev"
}
