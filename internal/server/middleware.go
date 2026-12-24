package server

import (
	"crypto/rand"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"runtime/debug"
	"time"

	"github.com/go-chi/chi/v5/middleware"

	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const requestIDHeader = "X-Request-Id"

var validRequestID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// requestID keeps a well-formed incoming X-Request-Id or generates one, stores
// it in the context and echoes it in the response.
func requestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(requestIDHeader)
		if !validRequestID.MatchString(id) {
			id = rand.Text()
		}
		w.Header().Set(requestIDHeader, id)
		next.ServeHTTP(w, r.WithContext(httpx.WithRequestID(r.Context(), id)))
	})
}

// accessLog logs one line per request. The query string is left out because
// it may hold search terms or signatures.
func accessLog(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			completed := false
			// Deferred so that aborted requests (see recoverer) are logged too.
			defer func() {
				status := ww.Status()
				if status == 0 && completed {
					status = http.StatusOK // net/http sends 200 for an empty response
				}
				level := slog.LevelInfo
				switch {
				case !completed:
					level = slog.LevelError
				case r.URL.Path == healthPath:
					// Probes would drown everything else; healthHandler logs failures.
					level = slog.LevelDebug
				case status == http.StatusServiceUnavailable:
					// Refused on purpose because of too much load (server_busy), not a
					// fault. An error for each would drown real ones in an attack.
				case status >= 500:
					level = slog.LevelError
				}
				log.LogAttrs(r.Context(), level, "http request",
					slog.String("method", r.Method),
					slog.String("path", r.URL.Path),
					slog.Int("status", status),
					slog.Int("bytes", ww.BytesWritten()),
					slog.Float64("duration_ms", float64(time.Since(start).Microseconds())/1000),
					slog.Bool("aborted", !completed),
				)
			}()
			next.ServeHTTP(ww, r)
			completed = true
		})
	}
}

// recoverer turns a panic into a logged 500. If the response has already
// started it aborts the connection instead, so the client does not mistake a
// truncated body for a complete one. It must run inside accessLog, whose
// writer tells whether the response has started.
func recoverer(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				v := recover()
				if v == nil {
					return
				}
				if v == http.ErrAbortHandler { //nolint:errorlint // sentinel panic value, compared like net/http does
					panic(v)
				}
				log.ErrorContext(r.Context(), "panic in handler",
					"panic", fmt.Sprint(v), "stack", string(debug.Stack()))
				if ww, ok := w.(middleware.WrapResponseWriter); ok && ww.Status() != 0 {
					panic(http.ErrAbortHandler)
				}
				// Headers meant for the response that was never sent.
				for _, h := range []string{"Content-Length", "Content-Encoding", "Cache-Control", "Etag", "Last-Modified", "Location", "Set-Cookie"} {
					w.Header().Del(h)
				}
				httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "Terjadi kesalahan pada server.")
			}()
			next.ServeHTTP(w, r)
		})
	}
}
