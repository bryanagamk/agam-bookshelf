//go:build dev

package config

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strings"
)

const devBuild = true

const dotEnvFile = ".env"

// devDefaults make `go run -tags dev ./cmd/server` work on a fresh clone.
var devDefaults = map[string]string{ //nolint:gosec // G101: public placeholders, compiled into dev builds only
	"DB_PATH":        "./data/library.db",
	"SESSION_SECRET": "dev-only-session-secret-not-for-production",
	"ADMIN_EMAIL":    "admin@example.com",
	"ADMIN_PASSWORD": "dev-admin-password",
	"APP_BASE_URL":   "http://localhost:5173",

	"STORAGE_LOCAL_DIR": "./data/storage",
}

// buildEnv looks a variable up in the process environment, then ./.env, then
// devDefaults. Empty values count as unset.
func buildEnv(getenv func(string) string) (func(string) string, error) {
	file := map[string]string{}
	f, err := os.Open(dotEnvFile)
	switch {
	case err == nil:
		defer func() { _ = f.Close() }()
		if file, err = parseDotEnv(f); err != nil {
			return nil, err
		}
	case !errors.Is(err, fs.ErrNotExist):
		return nil, err
	}
	return func(key string) string {
		for _, v := range []string{getenv(key), file[key]} {
			if strings.TrimSpace(v) != "" {
				return v
			}
		}
		return devDefaults[key]
	}, nil
}

// parseDotEnv reads KEY=VALUE lines, with optional `export ` and surrounding
// quotes. Only whole-line # comments are supported.
func parseDotEnv(r io.Reader) (map[string]string, error) {
	env := map[string]string{}
	sc := bufio.NewScanner(r)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(strings.TrimPrefix(line, "export "), "=")
		if !ok {
			return nil, fmt.Errorf("%s line %d: expected KEY=VALUE", dotEnvFile, n)
		}
		value = strings.TrimSpace(value)
		if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
			value = value[1 : len(value)-1]
		}
		env[strings.TrimSpace(key)] = value
	}
	return env, sc.Err()
}
