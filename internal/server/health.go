package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const (
	healthPath        = "/healthz"
	healthPingTimeout = 2 * time.Second
)

var errNoDatabase = errors.New("no database configured")

// health is the Health schema in api/components/schemas/system.yaml.
type health struct {
	Status  string `json:"status"`
	DB      string `json:"db"`
	Version string `json:"version"`
	Time    string `json:"time"`
}

// healthHandler serves GET /healthz. The reason for a failure is only logged,
// because the endpoint is public.
func healthHandler(d *app.Deps, log *slog.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Registered for all methods: a method chi does not know for this path
		// would fall through to the SPA, and HEAD would always look healthy.
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			apiMethodNotAllowed(w, r)
			return
		}
		body := health{Status: "ok", DB: "ok", Version: d.Version, Time: time.Now().UTC().Format(time.RFC3339)}
		status := http.StatusOK
		if err := pingDB(r.Context(), d.DBPinger); err != nil {
			log.ErrorContext(r.Context(), "health check failed", "err", err)
			body.Status, body.DB = "unavailable", "error"
			status = http.StatusServiceUnavailable
		}
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteJSON(w, status, body)
	}
}

func pingDB(ctx context.Context, db app.Pinger) error {
	if db == nil {
		return errNoDatabase
	}
	ctx, cancel := context.WithTimeout(ctx, healthPingTimeout)
	defer cancel()
	return db.Ping(ctx)
}
