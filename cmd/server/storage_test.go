package main

import (
	"bytes"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/bryanagamk/agam-bookshelf/internal/storage"
)

// TestLocalStorageOnlyInDevBinary checks real binaries. The dev build is the
// control: everything that production must not have is found there.
func TestLocalStorageOnlyInDevBinary(t *testing.T) {
	const object = storage.LocalFSPath + "/books/0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90.pdf"
	for name, tc := range map[string]struct {
		bin      string
		dev      bool
		get, put int
	}{
		"production": {buildBinary(t, "-ldflags=-s -w"), false, http.StatusNotFound, http.StatusMethodNotAllowed},
		"dev":        {buildBinary(t, "-tags=dev", "-ldflags=-s -w"), true, http.StatusForbidden, http.StatusForbidden},
	} {
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile(tc.bin)
			if err != nil {
				t.Fatal(err)
			}
			for _, marker := range []string{"storage.NewLocalFS", "storage.(*LocalFS)", storage.LocalFSPath} {
				if got := bytes.Contains(data, []byte(marker)); got != tc.dev {
					t.Errorf("binary contains %q: %v, want %v", marker, got, tc.dev)
				}
			}

			dir := filepath.Join(t.TempDir(), "storage")
			port, env := serverEnv(t)
			env = append(env, "STORAGE_LOCAL_DIR="+dir)
			if tc.dev { // later values win
				env = append(env, "R2_ACCESS_KEY_ID=", "R2_SECRET_ACCESS_KEY=")
			}
			var out bytes.Buffer
			cmd := exec.Command(tc.bin)
			cmd.Dir = t.TempDir() // no .env
			cmd.Env, cmd.Stdout, cmd.Stderr = env, &out, &out
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() { _ = cmd.Process.Kill() }()
			getHealthz(t, port)

			for method, want := range map[string]int{http.MethodGet: tc.get, http.MethodPut: tc.put} {
				req, err := http.NewRequest(method, "http://127.0.0.1:"+port+object, strings.NewReader("x"))
				if err != nil {
					t.Fatal(err)
				}
				resp, err := http.DefaultClient.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				body, _ := io.ReadAll(resp.Body)
				_ = resp.Body.Close()
				if resp.StatusCode != want {
					t.Errorf("%s %s = %d %s, want %d", method, object, resp.StatusCode, body, want)
				}
			}
			if _, err := os.Stat(dir); (err == nil) != tc.dev {
				t.Errorf("STORAGE_LOCAL_DIR: %v, want it created: %v", err, tc.dev)
			}
			_ = cmd.Process.Signal(syscall.SIGTERM)
			if err := cmd.Wait(); err != nil {
				t.Errorf("exit: %v\n%s", err, out.String())
			}
		})
	}
}
