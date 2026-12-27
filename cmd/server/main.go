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
	"github.com/bryanagamk/agam-bookshelf/internal/book"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/internal/user"
	"github.com/bryanagamk/agam-bookshelf/web"
)

// shutdownTimeout is how long in-flight requests may take after SIGTERM. It is
// below the 10 seconds `docker stop` waits before SIGKILL, which leaves time
// to close the database (at most one second, see internal/db).
const shutdownTimeout = 8 * time.Second

// version is set with -ldflags "-X main.version=$(git describe --tags --always)".
var version string

func main() {
	log := server.NewLogger(os.Stdout)
	slog.SetDefault(log)
	if err := run(context.Background(), log, openStorage); err != nil {
		var invalid *config.Error
		if errors.As(err, &invalid) {
			log.Error("invalid configuration, refusing to start", "problems", invalid.Problems)
		} else {
			log.Error("server failed", "err", err)
		}
		os.Exit(1)
	}
	log.Info("shutdown complete")
}

// run opens everything, serves until ctx is done or a signal arrives, and closes
// everything again. The deferred calls run on every way out, in this order:
// reading old books, storage cleanup, storage, session cleanup, database.
// openStorage is a parameter so that tests can make it fail.
func run(ctx context.Context, log *slog.Logger, openStorage storageOpener) (err error) {
	// After the first signal stop() restores the default behaviour, so a second
	// one kills the process at once.
	ctx, stop := signal.NotifyContext(ctx, syscall.SIGTERM, os.Interrupt)
	defer stop()
	context.AfterFunc(ctx, stop)

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	database, err := db.Open(ctx, cfg.DBPath, log)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := database.Close(); closeErr != nil {
			err = errors.Join(err, fmt.Errorf("close database: %w", closeErr))
		}
	}()
	authService := auth.New(database, cfg.SessionSecret, log)
	if err := user.Bootstrap(ctx, database, authService, cfg, log); err != nil {
		return fmt.Errorf("create the first admin: %w", err)
	}
	defer authService.StartCleanup(ctx)() // before the database

	deps := &app.Deps{
		Config:       cfg,
		Logger:       log,
		Version:      buildVersion(),
		Authenticate: authService.Authenticate,
		Auth:         authService,
		DBPinger:     database,
		DB:           database,
	}
	if stub := auth.DevStub(); stub != nil { // nil in production
		// The header wins over the cookie.
		deps.Authenticate = func(next http.Handler) http.Handler { return authService.Authenticate(stub(next)) }
		log.Warn("development build: the X-Dev-User header is trusted, do not deploy")
	}

	if cfg.GoogleBooksAPIKey == "" {
		log.Info("GOOGLE_BOOKS_API_KEY is not set, Fetch Info uses Open Library only")
	}

	var closeStorage func()
	if deps.Storage, closeStorage, err = openStorage(cfg, log); err != nil {
		return err
	}
	defer closeStorage()                 // before the database
	defer book.StartCleanup(ctx, deps)() // before the storage
	defer book.StartReread(ctx, deps)()  // before the storage

	spa, built := web.FS()
	if !built {
		log.Warn("SPA not built; serving placeholder page (run `make build`)")
	}

	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", net.JoinHostPort(listenHost, strconv.Itoa(cfg.Port)))
	if err != nil {
		return err
	}
	log.Info("listening", "addr", ln.Addr().String(), "version", deps.Version)
	return serve(ctx, ln, server.New(spa, deps), log, shutdownTimeout)
}

// serve handles requests until ctx is done, then stops accepting connections,
// waits up to timeout for in-flight requests and cancels those that remain.
func serve(ctx context.Context, ln net.Listener, h http.Handler, log *slog.Logger, timeout time.Duration) error {
	requests, cancelRequests := context.WithCancel(context.WithoutCancel(ctx))
	defer cancelRequests()
	srv := &http.Server{
		Handler:           h,
		BaseContext:       func(net.Listener) context.Context { return requests },
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	failed := make(chan error, 1)
	go func() { failed <- srv.Serve(ln) }()

	select {
	case err := <-failed:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}

	log.Info("shutting down", "timeout", timeout.String())
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		// srv.Close does not wait for handlers. Cancelling their contexts
		// interrupts their queries, and closing the database waits for those.
		cancelRequests()
		return errors.Join(fmt.Errorf("shutdown: %w", err), srv.Close())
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
