package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

type fakeDB struct {
	closed   atomic.Int32
	closeErr error
}

func (*fakeDB) Ping(context.Context) error { return nil }
func (f *fakeDB) Close() error             { f.closed.Add(1); return f.closeErr }

func listen(t *testing.T) net.Listener {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return ln
}

// startServe runs serve until a real SIGTERM, with one request in flight.
func startServe(t *testing.T, db *fakeDB, timeout time.Duration, release <-chan struct{}) (served, response chan error) {
	t.Helper()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM)
	t.Cleanup(stop)
	entered := make(chan struct{})
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		select {
		case <-release:
			_, _ = w.Write([]byte("done"))
		case <-r.Context().Done():
		}
	})
	ln := listen(t)
	served, response = make(chan error, 1), make(chan error, 1)
	go func() { served <- serve(ctx, ln, h, db, slog.New(slog.DiscardHandler), timeout) }()
	go func() {
		resp, err := http.Get("http://" + ln.Addr().String())
		if err == nil {
			defer resp.Body.Close()
			var body []byte
			if body, err = io.ReadAll(resp.Body); err == nil && string(body) != "done" {
				err = fmt.Errorf("body = %q", body)
			}
		}
		response <- err
	}()
	<-entered
	if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	<-ctx.Done()
	return served, response
}

func TestSIGTERMDrainsRequestsThenClosesDB(t *testing.T) {
	db := &fakeDB{}
	release := make(chan struct{})
	served, response := startServe(t, db, 10*time.Second, release)

	select {
	case err := <-served:
		t.Fatalf("serve returned with a request in flight: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if db.closed.Load() != 0 {
		t.Fatal("database closed with a request in flight")
	}
	close(release)
	if err := <-response; err != nil {
		t.Errorf("in-flight request: %v", err)
	}
	if err := <-served; err != nil {
		t.Errorf("serve: %v", err)
	}
	if n := db.closed.Load(); n != 1 {
		t.Errorf("database closed %d times, want 1", n)
	}
}

func TestShutdownTimeoutStillClosesDB(t *testing.T) {
	db := &fakeDB{closeErr: errors.New("close failed")}
	served, response := startServe(t, db, 20*time.Millisecond, nil)
	err := <-served
	if !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, db.closeErr) || db.closed.Load() != 1 {
		t.Errorf("err = %v, closed = %d", err, db.closed.Load())
	}
	if err := <-response; err == nil {
		t.Error("stuck request succeeded")
	}
}

func TestServeFailureClosesDB(t *testing.T) {
	db := &fakeDB{}
	ln := listen(t)
	_ = ln.Close()
	if err := serve(context.Background(), ln, http.NotFoundHandler(), db, slog.New(slog.DiscardHandler), time.Second); err == nil {
		t.Error("serve on a closed listener succeeded")
	}
	if db.closed.Load() != 1 {
		t.Error("database not closed")
	}
}

// serverEnv is a complete environment with a free port.
func serverEnv(t *testing.T) (port string, env []string) {
	t.Helper()
	ln := listen(t)
	_, port, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	_ = ln.Close()
	return port, []string{
		"PORT=" + port, "DB_PATH=" + filepath.Join(t.TempDir(), "library.db"),
		"SESSION_SECRET=s3cr3t-0123456789-0123456789-0123", "ADMIN_EMAIL=a@example.com", "ADMIN_PASSWORD=s3cr3t-pw",
		"R2_ENDPOINT=http://localhost:9000", "R2_BUCKET=b", "R2_ACCESS_KEY_ID=s3cr3t-id", "R2_SECRET_ACCESS_KEY=s3cr3t-key",
		"LITESTREAM_BUCKET=l", "LITESTREAM_ENDPOINT=http://localhost:9000", "APP_BASE_URL=http://localhost:" + port,
	}
}

// getHealthz waits for the server to start.
func getHealthz(t *testing.T, port string) (status int, body string) {
	t.Helper()
	var err error
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		var resp *http.Response
		if resp, err = http.Get("http://127.0.0.1:" + port + "/healthz"); err != nil {
			continue
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		return resp.StatusCode, string(b)
	}
	t.Fatalf("server did not start: %v", err)
	return 0, ""
}

func TestRun(t *testing.T) {
	port, env := serverEnv(t)
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		t.Setenv(k, v)
	}
	log := slog.New(slog.DiscardHandler)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- run(ctx, log) }()
	if status, body := getHealthz(t, port); status != http.StatusServiceUnavailable || strings.Contains(body, `"version":""`) {
		t.Errorf("healthz = %d %s", status, body)
	}

	// A second server on the same port fails instead of hanging.
	if err := run(ctx, log); !errors.Is(err, syscall.EADDRINUSE) {
		t.Errorf("port in use: err = %v", err)
	}
	cancel()
	if err := <-done; err != nil {
		t.Errorf("run: %v", err)
	}

	t.Setenv("MAX_UPLOAD_MB", "many")
	if err := run(context.Background(), log); err == nil {
		t.Error("invalid configuration accepted")
	}
}

func buildBinary(t *testing.T, args ...string) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "server")
	args = append([]string{"build", "-trimpath", "-o", bin}, append(args, ".")...)
	if out, err := exec.Command("go", args...).CombinedOutput(); err != nil {
		t.Fatalf("go %v: %v\n%s", args, err, out)
	}
	return bin
}

// TestProductionBinary checks the real binary, built like `make build`.
func TestProductionBinary(t *testing.T) {
	prod := buildBinary(t, "-ldflags=-s -w -X main.version=v9.9.9")

	dev := buildBinary(t, "-tags=dev", "-ldflags=-s -w")

	t.Run("no dev stub", func(t *testing.T) {
		// Function names stay in the binary (pclntab) even with -s -w. The dev
		// build is the control: the markers must be found there.
		for _, marker := range []string{"internal/auth.devStubMiddleware", "X-Dev-User", "dev-only-session-secret"} {
			for bin, want := range map[string]bool{prod: false, dev: true} {
				data, err := os.ReadFile(bin)
				if err != nil {
					t.Fatal(err)
				}
				if got := bytes.Contains(data, []byte(marker)); got != want {
					t.Errorf("%q in %s: %v, want %v", marker, map[bool]string{true: "dev", false: "production"}[want], got, want)
				}
			}
		}
	})

	t.Run("only the dev build is limited to loopback", func(t *testing.T) {
		for bin, loopback := range map[string]bool{prod: false, dev: true} {
			port, env := serverEnv(t)
			var out bytes.Buffer
			cmd := exec.Command(bin)
			cmd.Dir = t.TempDir() // no .env
			cmd.Env, cmd.Stdout, cmd.Stderr = env, &out, &out
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			getHealthz(t, port)
			_ = cmd.Process.Signal(syscall.SIGTERM)
			if err := cmd.Wait(); err != nil {
				t.Errorf("exit: %v", err)
			}
			if got := strings.Contains(out.String(), `"addr":"127.0.0.1:`+port); got != loopback {
				t.Errorf("loopback only = %v, want %v\n%s", got, loopback, out.String())
			}
		}
	})

	t.Run("refuses to start without configuration", func(t *testing.T) {
		cmd := exec.Command(prod)
		cmd.Env = []string{"SESSION_SECRET=s3cr3t"}
		out, err := cmd.CombinedOutput()
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 1 {
			t.Fatalf("err = %v, want exit code 1\n%s", err, out)
		}
		if !bytes.Contains(out, []byte("DB_PATH is required")) || bytes.Contains(out, []byte("s3cr3t")) {
			t.Fatalf("output: %s", out)
		}
	})

	t.Run("healthz and SIGTERM", func(t *testing.T) {
		port, env := serverEnv(t)
		var out bytes.Buffer
		cmd := exec.Command(prod)
		cmd.Stdout, cmd.Stderr = &out, &out
		cmd.Env = env
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = cmd.Process.Kill() }()

		status, body := getHealthz(t, port)
		// AB-003 connects the database and changes this to 200 / "db":"ok".
		if status != http.StatusServiceUnavailable || !strings.Contains(body, `"db":"error","version":"v9.9.9"`) {
			t.Errorf("healthz = %d %s", status, body)
		}

		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Errorf("exit after SIGTERM: %v", err)
		}
		if !strings.Contains(out.String(), "shutdown complete") || strings.Contains(out.String(), "s3cr3t") {
			t.Errorf("log:\n%s", out.String())
		}
	})
}
