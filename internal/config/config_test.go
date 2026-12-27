package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"strings"
	"testing"
)

func validEnv() map[string]string {
	return map[string]string{
		"DB_PATH":              "/data/library.db",
		"SESSION_SECRET":       "s3cr3t-session-0123456789-0123456789",
		"ADMIN_EMAIL":          "admin@agamtech.id",
		"ADMIN_PASSWORD":       "s3cr3t-admin",
		"R2_ENDPOINT":          "https://acc.r2.cloudflarestorage.com",
		"R2_BUCKET":            "books",
		"R2_ACCESS_KEY_ID":     "s3cr3t-key-id",
		"R2_SECRET_ACCESS_KEY": "s3cr3t-access-key",
		"LITESTREAM_BUCKET":    "books-db",
		"LITESTREAM_ENDPOINT":  "https://acc.r2.cloudflarestorage.com",
		"APP_BASE_URL":         "https://Book.agamtech.id/",
	}
}

func with(changes map[string]string) func(string) string {
	env := validEnv()
	maps.Copy(env, changes)
	return func(k string) string { return env[k] }
}

func TestParseValid(t *testing.T) {
	c, err := parse(with(nil), false)
	if err != nil {
		t.Fatal(err)
	}
	want := Config{
		Port: 8080, DBPath: "/data/library.db",
		SessionSecret: "s3cr3t-session-0123456789-0123456789",
		AdminEmail:    "admin@agamtech.id", AdminPassword: "s3cr3t-admin",
		R2:          R2{"https://acc.r2.cloudflarestorage.com", "books", "s3cr3t-key-id", "s3cr3t-access-key"},
		Litestream:  Litestream{"books-db", "https://acc.r2.cloudflarestorage.com"},
		MaxUploadMB: 500, AppBaseURL: "https://book.agamtech.id",
	}
	if *c != want {
		t.Fatalf("got %+v, want %+v", *c, want)
	}
	if !c.R2.Configured() || c.MaxUploadBytes() != 500*1024*1024 {
		t.Fatalf("Configured = %v, MaxUploadBytes = %d", c.R2.Configured(), c.MaxUploadBytes())
	}

	c, err = parse(with(map[string]string{"PORT": "9000", "MAX_UPLOAD_MB": "20", "STORAGE_LOCAL_DIR": "/ignored", "GOOGLE_BOOKS_API_KEY": " s3cr3t-google\n"}), false)
	if err != nil || c.GoogleBooksAPIKey.Reveal() != "s3cr3t-google" || c.Port != 9000 || c.MaxUploadMB != 20 || c.StorageLocalDir != "" {
		t.Fatalf("got %+v, %v", c, err)
	}
}

func TestParseServiceWorker(t *testing.T) {
	for value, off := range map[string]bool{"": false, "on": false, "off": true, " OFF\n": true} {
		c, err := parse(with(map[string]string{"SERVICE_WORKER": value}), false)
		if err != nil || c.ServiceWorkerOff != off {
			t.Errorf("SERVICE_WORKER=%q: got %+v, %v", value, c, err)
		}
	}
}

func TestParseRequiredVariables(t *testing.T) {
	for key := range validEnv() {
		for _, empty := range []string{"", "  "} {
			_, err := parse(with(map[string]string{key: empty}), false)
			var invalid *Error
			if !errors.As(err, &invalid) || len(invalid.Problems) != 1 || invalid.Problems[0] != key+" is required" {
				t.Errorf("%s=%q: err = %v", key, empty, err)
			}
		}
	}

	_, err := parse(func(string) string { return "" }, false)
	var invalid *Error
	if !errors.As(err, &invalid) || len(invalid.Problems) != len(validEnv()) {
		t.Errorf("empty environment: err = %v, want all %d problems", err, len(validEnv()))
	}
}

func TestParseInvalidValues(t *testing.T) {
	tests := []struct{ key, value string }{
		{"PORT", "http"},
		{"PORT", "0"},
		{"PORT", "65536"},
		{"MAX_UPLOAD_MB", "-1"},
		{"MAX_UPLOAD_MB", "5121"},
		{"SERVICE_WORKER", "false"},
		{"SESSION_SECRET", "s3cr3t-short"},
		{"SESSION_SECRET", "change-me-to-a-long-random-string"},
		{"ADMIN_PASSWORD", "s3cr3t7"},
		{"ADMIN_PASSWORD", strings.Repeat("x", 129)},
		{"ADMIN_PASSWORD", "change-me"},
		{"ADMIN_PASSWORD", "s3cr3t-admin\n"},
		{"ADMIN_PASSWORD", "\r\ns3cr3t-admin"},
		{"ADMIN_EMAIL", "admin"},
		{"ADMIN_EMAIL", "Admin <admin@example.com>"},
		{"APP_BASE_URL", "book.agamtech.id"},
		{"APP_BASE_URL", "ftp://book.agamtech.id"},
		{"APP_BASE_URL", "https://book.agamtech.id/app"},
		{"APP_BASE_URL", "https://"},
		{"APP_BASE_URL", "https://book.agamtech.id:0"},
		{"APP_BASE_URL", "https://book.agamtech.id:65536"},
		{"APP_BASE_URL", "https://book.agamtech.id:99999999999999999999"},
		{"R2_ENDPOINT", "https://<account-id>.r2.cloudflarestorage.com"},
		{"R2_ENDPOINT", "https://user:s3cr3t@example.com"},
	}
	for _, tt := range tests {
		_, err := parse(with(map[string]string{tt.key: tt.value}), false)
		var invalid *Error
		if !errors.As(err, &invalid) || len(invalid.Problems) != 1 || !strings.HasPrefix(invalid.Problems[0], tt.key+" ") {
			t.Errorf("%s=%q: err = %v", tt.key, tt.value, err)
			continue
		}
		if strings.Contains(err.Error(), "s3cr3t") {
			t.Errorf("%s: error leaks the value: %v", tt.key, err)
		}
	}
}

// The result must equal the Origin header a browser sends for that URL.
func TestAppBaseURLIsAnOrigin(t *testing.T) {
	for in, want := range map[string]string{
		"https://book.agamtech.id:443/": "https://book.agamtech.id",
		"http://localhost:80":           "http://localhost",
		"http://localhost:5173":         "http://localhost:5173",
		"https://example.com:80":        "https://example.com:80",
		"http://example.com:443":        "http://example.com:443",
		"http://[::1]:80":               "http://[::1]",
		"http://[::1]:8080":             "http://[::1]:8080",
	} {
		c, err := parse(with(map[string]string{"APP_BASE_URL": in}), false)
		if err != nil || c.AppBaseURL != want {
			t.Errorf("%s: got %+v, %v, want %s", in, c, err, want)
		}
	}
}

func TestParseLenient(t *testing.T) {
	c, err := parse(with(map[string]string{
		"SESSION_SECRET": "change-me-to-a-long-random-string", "ADMIN_PASSWORD": "change-me",
		"R2_ENDPOINT": "https://<account-id>.r2.cloudflarestorage.com", "R2_ACCESS_KEY_ID": "", "R2_SECRET_ACCESS_KEY": "",
		"LITESTREAM_BUCKET": "", "LITESTREAM_ENDPOINT": "", "STORAGE_LOCAL_DIR": "/tmp/storage",
	}), true)
	if err != nil {
		t.Fatal(err)
	}
	if c.R2.Configured() || c.StorageLocalDir != "/tmp/storage" {
		t.Errorf("R2 = %+v, StorageLocalDir = %q; want local storage", c.R2, c.StorageLocalDir)
	}
	if _, err := parse(with(map[string]string{"R2_ACCESS_KEY_ID": ""}), true); err == nil {
		t.Error("half-configured R2 keys were accepted")
	}
	if _, err := parse(with(map[string]string{"DB_PATH": ""}), true); err == nil {
		t.Error("missing DB_PATH was accepted")
	}
}

func TestSecretsAreRedacted(t *testing.T) {
	c, err := parse(with(map[string]string{"GOOGLE_BOOKS_API_KEY": "s3cr3t-google"}), false)
	if err != nil {
		t.Fatal(err)
	}
	js, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	var log bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&log, nil))
	logger.Info("x", "cfg", c, "secret", c.SessionSecret)
	slog.New(slog.NewTextHandler(&log, nil)).Info("x", "cfg", c, "secret", c.SessionSecret)

	for _, out := range []string{fmt.Sprintf("%v %+v %#v %s %q", *c, *c, *c, c.AdminPassword, c.AdminPassword), string(js), log.String()} {
		if strings.Contains(out, "s3cr3t") || !strings.Contains(out, redacted) {
			t.Errorf("secret not redacted in %s", out)
		}
	}
	if c.SessionSecret.Reveal() != validEnv()["SESSION_SECRET"] || Secret("").String() != "" {
		t.Error("Reveal or empty String is wrong")
	}
}
