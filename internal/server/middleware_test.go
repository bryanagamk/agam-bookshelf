package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

func logLines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var lines []map[string]any
	dec := json.NewDecoder(buf)
	for {
		var line map[string]any
		if err := dec.Decode(&line); errors.Is(err, io.EOF) {
			return lines
		} else if err != nil {
			t.Fatalf("log is not JSON: %v", err)
		}
		lines = append(lines, line)
	}
}

// stack is the middleware chain of New around h.
func stack(log *slog.Logger, h http.HandlerFunc) http.Handler {
	return requestID(accessLog(log)(recoverer(log)(h)))
}

func TestRequestID(t *testing.T) {
	var seen string
	h := requestID(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { seen = httpx.RequestID(r.Context()) }))
	for _, tt := range []struct {
		in   string
		keep bool
	}{{"abc-123", true}, {"", false}, {"bad id\n", false}, {strings.Repeat("a", 65), false}} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("X-Request-Id", tt.in)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if seen == "" || rec.Header().Get("X-Request-Id") != seen || (seen == tt.in) != tt.keep {
			t.Errorf("in %q: context %q, response %q", tt.in, seen, rec.Header().Get("X-Request-Id"))
		}
	}
}

func TestAccessLog(t *testing.T) {
	var buf bytes.Buffer
	log := NewLogger(&buf)
	h := stack(log, func(w http.ResponseWriter, r *http.Request) {
		log.With("k", "v").InfoContext(r.Context(), "from handler")
		_, _ = w.Write([]byte("hello"))
	})
	r := httptest.NewRequest(http.MethodGet, "/api/books?q=private-term", nil)
	r.Header.Set("X-Request-Id", "req-1")
	h.ServeHTTP(httptest.NewRecorder(), r)

	if strings.Contains(buf.String(), "private-term") {
		t.Errorf("query string was logged: %s", buf.String())
	}
	lines := logLines(t, &buf)
	if len(lines) != 2 || lines[0]["request_id"] != "req-1" || lines[0]["k"] != "v" {
		t.Fatalf("lines = %v", lines)
	}
	got := lines[1]
	if got["request_id"] != "req-1" || got["path"] != "/api/books" || got["status"] != 200.0 || got["bytes"] != 5.0 || got["level"] != "INFO" {
		t.Fatalf("access log = %v", got)
	}

	// Successful probes are not logged.
	stack(log, func(http.ResponseWriter, *http.Request) {}).
		ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if buf.Len() != 0 {
		t.Errorf("health probe was logged: %s", buf.String())
	}
}

// Requests refused because of too much load must not look like faults: there may
// be thousands of them.
func TestAccessLogLevels(t *testing.T) {
	for status, want := range map[int]string{200: "INFO", 429: "INFO", 499: "INFO", 500: "ERROR", 502: "ERROR", 503: "INFO"} {
		var buf bytes.Buffer
		stack(NewLogger(&buf), func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }).
			ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/books", nil))
		if lines := logLines(t, &buf); len(lines) != 1 || lines[0]["level"] != want {
			t.Errorf("%d: %v, want %s", status, lines, want)
		}
	}
}

func TestRecoverBeforeResponse(t *testing.T) {
	var buf bytes.Buffer
	h := stack(NewLogger(&buf), func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "3")
		w.Header().Set("Set-Cookie", "a=b")
		panic("boom-detail")
	})
	srv := httptest.NewServer(h)
	defer srv.Close()
	resp, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != 500 || !strings.Contains(string(body), `"code":"internal_error"`) ||
		strings.Contains(string(body), "boom-detail") || resp.Header.Get("Set-Cookie") != "" {
		t.Fatalf("got %d %s %v", resp.StatusCode, body, resp.Header)
	}
	srv.Close() // the access log line is written after the response
	lines := logLines(t, &buf)
	if len(lines) != 2 || lines[0]["panic"] != "boom-detail" || lines[0]["request_id"] == nil ||
		!strings.Contains(lines[0]["stack"].(string), "TestRecoverBeforeResponse") || lines[1]["status"] != 500.0 {
		t.Fatalf("lines = %v", lines)
	}
}

func TestRecoverAfterResponseStartedAborts(t *testing.T) {
	var buf bytes.Buffer
	srv := httptest.NewServer(stack(NewLogger(&buf), func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("partial"))
		w.(http.Flusher).Flush()
		panic("boom")
	}))
	defer srv.Close()
	resp, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if body, err := io.ReadAll(resp.Body); err == nil {
		t.Fatalf("truncated response looks complete: %q", body)
	}
	srv.Close()
	lines := logLines(t, &buf)
	if len(lines) != 2 || lines[1]["aborted"] != true || lines[1]["level"] != "ERROR" {
		t.Fatalf("lines = %v", lines)
	}
}

type pingFunc func(context.Context) error

func (f pingFunc) Ping(ctx context.Context) error { return f(ctx) }

func TestHealth(t *testing.T) {
	tests := []struct {
		name       string
		db         app.Pinger
		code       int
		status, dB string
	}{
		{"healthy", pingFunc(func(context.Context) error { return nil }), 200, "ok", "ok"},
		{"ping fails", pingFunc(func(context.Context) error { return errors.New("disk path detail") }), 503, "unavailable", "error"},
		{"no database", nil, 503, "unavailable", "error"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var buf bytes.Buffer
			h := New(testSPA(), &app.Deps{Logger: NewLogger(&buf), Version: "v1.2.3", DBPinger: tt.db})
			rec := do(t, h, http.MethodGet, "/healthz")
			var body map[string]string
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			// Exactly the required properties of the Health schema.
			if rec.Code != tt.code || len(body) != 4 || body["status"] != tt.status || body["db"] != tt.dB || body["version"] != "v1.2.3" {
				t.Fatalf("got %d %v", rec.Code, body)
			}
			// One line per failed probe, with the reason; none when healthy.
			lines := logLines(t, &buf)
			if tt.code == 200 && len(lines) != 0 {
				t.Errorf("healthy probe logged %v", lines)
			}
			if tt.code != 200 && (len(lines) != 1 || lines[0]["err"] == nil || lines[0]["level"] != "ERROR" || lines[0]["request_id"] == nil) {
				t.Errorf("failed probe logged %v, want one line with err", lines)
			}
			if ts, err := time.Parse("2006-01-02T15:04:05Z", body["time"]); err != nil || time.Since(ts) > time.Minute {
				t.Errorf("time = %q", body["time"])
			}
			if strings.Contains(rec.Body.String(), "disk path detail") {
				t.Error("ping error leaked into the public response")
			}
			if head := do(t, h, http.MethodHead, "/healthz"); head.Code != tt.code {
				t.Errorf("HEAD = %d, want %d", head.Code, tt.code)
			}
			if post := do(t, h, http.MethodPost, "/healthz"); post.Code != 405 || post.Header().Get("Allow") == "" {
				t.Errorf("POST = %d", post.Code)
			}
		})
	}
}

func TestHealthPingHasDeadline(t *testing.T) {
	db := pingFunc(func(ctx context.Context) error {
		if _, ok := ctx.Deadline(); !ok {
			t.Error("ping context has no deadline")
		}
		return nil
	})
	if err := pingDB(context.Background(), db); err != nil {
		t.Fatal(err)
	}
}

func TestAuthenticateAppliesToAPIOnly(t *testing.T) {
	register := func(r chi.Router, _ *app.Deps) {
		r.With(auth.RequireRole(auth.RoleReader)).Get("/books", func(http.ResponseWriter, *http.Request) {})
	}
	calls := 0
	d := &app.Deps{Logger: slog.New(slog.DiscardHandler), Authenticate: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), auth.User{ID: 1, Role: auth.RoleReader})))
		})
	}}
	h := newRouter(testSPA(), d, register)
	do(t, h, http.MethodGet, "/")
	do(t, h, http.MethodGet, "/healthz")
	if calls != 0 {
		t.Errorf("authenticator ran %d times outside /api", calls)
	}
	if rec := do(t, h, http.MethodGet, "/api/books"); rec.Code != http.StatusOK || calls != 1 {
		t.Errorf("authenticated: status %d, calls %d", rec.Code, calls)
	}

	// Without an authenticator nobody gets in.
	h = newRouter(testSPA(), &app.Deps{Logger: d.Logger}, register)
	r := httptest.NewRequest(http.MethodGet, "/api/books", nil)
	r.Header.Set("X-Dev-User", "1:admin")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("no authenticator: status %d, want 401", rec.Code)
	}
}
