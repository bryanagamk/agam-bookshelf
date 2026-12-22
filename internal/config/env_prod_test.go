//go:build !dev

package config

import (
	"os"
	"strings"
	"testing"
)

// A production build must ignore .env and have no fallback values.
func TestLoadProductionIsStrict(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.WriteFile(".env", []byte("DB_PATH=/from/dotenv.db\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Load(func(string) string { return "" })
	if err == nil || !strings.Contains(err.Error(), "DB_PATH is required") {
		t.Fatalf("err = %v, want DB_PATH is required", err)
	}
	if c, err := Load(with(nil)); err != nil || c.DBPath != "/data/library.db" {
		t.Fatalf("valid environment: %+v, %v", c, err)
	}
}
