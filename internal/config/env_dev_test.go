//go:build dev

package config

import (
	"os"
	"path/filepath"
	"testing"
)

func none(string) string { return "" }

func TestLoadDevDefaults(t *testing.T) {
	t.Chdir(t.TempDir())
	c, err := Load(none)
	if err != nil {
		t.Fatal(err)
	}
	if c.DBPath != "./data/library.db" || c.R2.Configured() || c.StorageLocalDir != "./data/storage" || c.AppBaseURL != "http://localhost:5173" {
		t.Fatalf("got %+v", c)
	}
}

func TestLoadDevDotEnv(t *testing.T) {
	t.Chdir(t.TempDir())
	content := "# comment\n\nPORT=9001\nexport DB_PATH='/tmp/a b.db'\nADMIN_PASSWORD=\"has=equals\"\nADMIN_EMAIL=\n"
	if err := os.WriteFile(dotEnvFile, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(func(k string) string {
		if k == "PORT" {
			return "9002"
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != 9002 || c.DBPath != "/tmp/a b.db" || c.AdminPassword.Reveal() != "has=equals" || c.AdminEmail != "admin@example.com" {
		t.Fatalf("got %+v", c)
	}

	if err := os.WriteFile(dotEnvFile, []byte("s3cr3t\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(none); err == nil || err.Error() != ".env line 1: expected KEY=VALUE" {
		t.Fatalf("err = %v", err)
	}
}

// `cp .env.example .env` must give a working development setup.
func TestLoadDevEnvExample(t *testing.T) {
	example, err := os.ReadFile(filepath.Join("..", "..", ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile(dotEnvFile, example, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(none); err != nil {
		t.Fatal(err)
	}
}
