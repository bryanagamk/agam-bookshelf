package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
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

	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

func listen(t *testing.T) net.Listener {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return ln
}

// startServe runs serve until a real SIGTERM, with one request in flight.
func startServe(t *testing.T, timeout time.Duration, release <-chan struct{}) (served, response chan error) {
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
	go func() { served <- serve(ctx, ln, h, slog.New(slog.DiscardHandler), timeout) }()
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

func TestSIGTERMDrainsRequests(t *testing.T) {
	release := make(chan struct{})
	served, response := startServe(t, 10*time.Second, release)
	select {
	case err := <-served:
		t.Fatalf("serve returned with a request in flight: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	if err := <-response; err != nil {
		t.Errorf("in-flight request: %v", err)
	}
	if err := <-served; err != nil {
		t.Errorf("serve: %v", err)
	}
}

func TestShutdownTimeout(t *testing.T) {
	served, response := startServe(t, 20*time.Millisecond, nil)
	if err := <-served; !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("serve: %v", err)
	}
	if err := <-response; err == nil {
		t.Error("stuck request succeeded")
	}
}

// After the timeout, handlers may still be running queries, because
// http.Server.Close does not wait for them. Their queries must be interrupted
// and rolled back before the database closes.
func TestShutdownTimeoutInterruptsQueries(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	log := slog.New(slog.DiscardHandler)
	database, err := db.Open(context.Background(), path, log)
	if err != nil {
		t.Fatal(err)
	}
	entered, wrote := make(chan struct{}), make(chan error, 1)
	h := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		// The request body is never read, so net/http itself would not notice
		// that the connection was closed.
		wrote <- database.Write(r.Context(), func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(r.Context(), "INSERT INTO tags (name) VALUES ('unfinished')"); err != nil {
				return err
			}
			close(entered)
			_, err := tx.ExecContext(r.Context(), `INSERT INTO tags (name)
				WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x FROM c WHERE x < 0`)
			return err
		})
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ln := listen(t)
	served := make(chan error, 1)
	go func() { served <- serve(ctx, ln, h, log, 50*time.Millisecond) }()
	go func() {
		if resp, err := http.Post("http://"+ln.Addr().String(), "text/plain", strings.NewReader("body")); err == nil {
			_ = resp.Body.Close()
		}
	}()
	<-entered
	cancel()

	if err := <-served; !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("serve: %v", err)
	}
	if err := database.Close(); err != nil { // what run does next
		t.Error(err)
	}
	if err := <-wrote; err == nil {
		t.Error("the endless write succeeded")
	}
	wantCleanDB(t, path)
}

// wantCleanDB checks that the database was closed properly and has no tags.
func wantCleanDB(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path + "-wal"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("WAL file left behind: %v", err)
	}
	d, err := db.Open(context.Background(), path, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	var integrity string
	var migrations, tags int
	err = d.Read().QueryRowContext(context.Background(), `SELECT (SELECT integrity_check FROM pragma_integrity_check),
		(SELECT count(*) FROM schema_migrations), (SELECT count(*) FROM tags)`).Scan(&integrity, &migrations, &tags)
	if err != nil || integrity != "ok" || migrations == 0 || tags != 0 {
		t.Errorf("integrity %q, %d migrations, %d tags, %v", integrity, migrations, tags, err)
	}
}

func TestServeFailure(t *testing.T) {
	ln := listen(t)
	_ = ln.Close()
	if err := serve(context.Background(), ln, http.NotFoundHandler(), slog.New(slog.DiscardHandler), time.Second); err == nil {
		t.Error("serve on a closed listener succeeded")
	}
}

// setServerEnv is serverEnv for run in this process.
func setServerEnv(t *testing.T) (port, dbPath string) {
	t.Helper()
	port, env := serverEnv(t)
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		t.Setenv(k, v)
	}
	return port, os.Getenv("DB_PATH")
}

func TestRunClosesDatabaseOnEveryExit(t *testing.T) {
	log := slog.New(slog.DiscardHandler)

	t.Run("storage fails", func(t *testing.T) {
		_, path := setServerEnv(t)
		boom := errors.New("boom")
		err := run(context.Background(), log, func(*config.Config, *slog.Logger) (storage.Storage, func(), error) {
			if _, err := os.Stat(path + "-wal"); err != nil {
				t.Errorf("database is not open yet: %v", err)
			}
			return nil, nil, boom
		})
		if !errors.Is(err, boom) {
			t.Errorf("err = %v, want boom", err)
		}
		wantCleanDB(t, path)
	})

	// opener records whether storage was closed while the database was open.
	opener := func(path string, closed *int) storageOpener {
		return func(*config.Config, *slog.Logger) (storage.Storage, func(), error) {
			return nil, func() {
				*closed++
				if _, err := os.Stat(path + "-wal"); err != nil {
					t.Errorf("database was closed before storage: %v", err)
				}
			}, nil
		}
	}

	t.Run("port in use", func(t *testing.T) {
		port, path := setServerEnv(t)
		ln, err := net.Listen("tcp", net.JoinHostPort(listenHost, port))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = ln.Close() }()
		closed := 0
		if err := run(context.Background(), log, opener(path, &closed)); !errors.Is(err, syscall.EADDRINUSE) || closed != 1 {
			t.Errorf("err = %v, storage closed %d times", err, closed)
		}
		wantCleanDB(t, path)
	})

	t.Run("shutdown", func(t *testing.T) {
		port, path := setServerEnv(t)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		closed, done := 0, make(chan error, 1)
		go func() { done <- run(ctx, log, opener(path, &closed)) }()
		if status, body := getHealthz(t, port); status != http.StatusOK || strings.Contains(body, `"version":""`) {
			t.Errorf("healthz = %d %s", status, body)
		}
		cancel()
		if err := <-done; err != nil || closed != 1 {
			t.Errorf("err = %v, storage closed %d times", err, closed)
		}
		wantCleanDB(t, path)
	})

	t.Run("invalid configuration", func(t *testing.T) {
		_, path := setServerEnv(t)
		t.Setenv("MAX_UPLOAD_MB", "many")
		if err := run(context.Background(), log, openStorage); err == nil {
			t.Error("invalid configuration accepted")
		}
		if _, err := os.Stat(path); err == nil {
			t.Error("database was created before the configuration was checked")
		}
	})
}

// TestOldBooksAreReadAgain starts the server with the database of an older one.
func TestOldBooksAreReadAgain(t *testing.T) {
	port, path := setServerEnv(t)
	files, err := storage.NewLocalFS(storage.LocalFSOptions{Dir: t.TempDir(), BaseURL: "http://localhost/_storage"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = files.Close() }()
	pdf, err := os.ReadFile("../../testdata/pdf/tools/calibre-xmp.pdf")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	keys := []string{storage.BookKey("0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90"), storage.BookKey("0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a91")}
	old, err := db.Open(ctx, path, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	err = old.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DROP TABLE pdf_rereads; DELETE FROM schema_migrations WHERE version = 107"); err != nil {
			return err
		}
		for i, key := range keys {
			if _, err := tx.ExecContext(ctx, `INSERT INTO books (id, title, storage_key, file_size_bytes, file_sha256, page_count)
				VALUES (?, 'Judul Lama', ?, ?, ?, 1)`, i+1, key, len(pdf), key); err != nil {
				return err
			}
			if err := db.BooksFTS.Insert(ctx, tx, int64(i+1)); err != nil {
				return err
			}
		}
		return nil
	})
	if err = errors.Join(err, old.Close(), files.Put(ctx, keys[0], bytes.NewReader(pdf), int64(len(pdf)))); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	hanging, done := make(chan struct{}), make(chan error, 1)
	var closed, closedEarly atomic.Bool
	go func() {
		done <- run(ctx, slog.New(slog.DiscardHandler), func(*config.Config, *slog.Logger) (storage.Storage, func(), error) {
			return hangingStorage{files, keys[1], hanging, &closed, &closedEarly}, func() { closed.Store(true) }, nil
		})
	}()
	<-hanging // the first book is done, and the storage does not answer for the second one
	if status, body := getHealthz(t, port); status != http.StatusOK {
		t.Errorf("healthz = %d %s", status, body)
	}
	req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1:"+port+"/api/books/1", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(login(t, port))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var b struct {
		Title, Publisher, Series string
		PublishedYear            int     `json:"published_year"`
		SeriesIndex              float64 `json:"series_index"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&b); err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprintf("%s|%s|%d|%s|%v", b.Title, b.Publisher, b.PublishedYear, b.Series, b.SeriesIndex); got != "Judul Lama|Penerbit Contoh|2005|Seri Contoh|2.5" {
		t.Errorf("status %d, got %s", resp.StatusCode, got)
	}

	start := time.Now()
	cancel()
	if err := <-done; err != nil {
		t.Error(err)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("the shutdown took %v", d)
	}
	if closedEarly.Load() || !closed.Load() {
		t.Error("the storage was closed while a book was read, or never")
	}
	wantCleanDB(t, path)
}

// hangingStorage does not answer for one object until the request is cancelled.
type hangingStorage struct {
	storage.Storage
	key                 string
	hanging             chan struct{}
	closed, closedEarly *atomic.Bool
}

func (s hangingStorage) Open(ctx context.Context, key string, rng storage.Range) (*storage.Object, error) {
	if key != s.key {
		return s.Storage.Open(ctx, key, rng)
	}
	close(s.hanging)
	<-ctx.Done()
	time.Sleep(50 * time.Millisecond)
	s.closedEarly.Store(s.closed.Load())
	return nil, ctx.Err()
}

func login(t *testing.T, port string) *http.Cookie {
	t.Helper()
	resp, err := http.Post("http://127.0.0.1:"+port+"/api/auth/login", "application/json", strings.NewReader(`{"email":"a@example.com","password":"s3cr3t-pw"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	cookies := resp.Cookies()
	if resp.StatusCode != http.StatusOK || len(cookies) != 1 {
		t.Fatalf("login: status %d, cookies %v", resp.StatusCode, cookies)
	}
	return cookies[0]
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

// checkFirstAdmin logs in as the admin of serverEnv.
func checkFirstAdmin(t *testing.T, port string) {
	t.Helper()
	base := "http://127.0.0.1:" + port + "/api/auth/"
	resp, err := http.Post(base+"login", "application/json", strings.NewReader(`{"email":"a@example.com","password":"s3cr3t-pw"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	cookies := resp.Cookies()
	if resp.StatusCode != http.StatusOK || len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly {
		t.Fatalf("login: status %d, cookies %v", resp.StatusCode, cookies)
	}
	for header, want := range map[string]int{"Cookie": http.StatusOK, "X-Dev-User": http.StatusUnauthorized} {
		req, err := http.NewRequest(http.MethodGet, base+"me", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set(header, map[string]string{"Cookie": cookies[0].Name + "=" + cookies[0].Value, "X-Dev-User": "1:admin"}[header])
		me, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = me.Body.Close()
		if me.StatusCode != want {
			t.Errorf("GET /api/auth/me with %s: status %d, want %d", header, me.StatusCode, want)
		}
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
			if n := strings.Count(out.String(), "GOOGLE_BOOKS_API_KEY is not set"); n != 1 {
				t.Errorf("%d lines about the missing API key, want 1\n%s", n, out.String())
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
		env = append(env, "GOOGLE_BOOKS_API_KEY=s3cr3t-google")
		var out bytes.Buffer
		cmd := exec.Command(prod)
		cmd.Stdout, cmd.Stderr = &out, &out
		cmd.Env = env
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = cmd.Process.Kill() }()

		status, body := getHealthz(t, port)
		if status != http.StatusOK || !strings.Contains(body, `"status":"ok","db":"ok","version":"v9.9.9"`) {
			t.Errorf("healthz = %d %s", status, body)
		}
		var path string
		for _, kv := range env {
			if p, ok := strings.CutPrefix(kv, "DB_PATH="); ok {
				path = p
			}
		}
		if _, err := os.Stat(path + "-wal"); err != nil {
			t.Errorf("no WAL while running: %v", err)
		}

		checkFirstAdmin(t, port)

		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Errorf("exit after SIGTERM: %v", err)
		}
		if !strings.Contains(out.String(), "shutdown complete") || strings.Contains(out.String(), "s3cr3t") || strings.Contains(out.String(), "GOOGLE_BOOKS_API_KEY") {
			t.Errorf("log:\n%s", out.String())
		}
		wantCleanDB(t, path)
	})
}
