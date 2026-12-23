package httpx

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDecodeJSON(t *testing.T) {
	const jsonType = "application/json"
	for _, tt := range []struct {
		name, contentType, body string
		status                  int // 0 = accepted
		contains                string
	}{
		{"ok", jsonType, `{"name":"x","n":1}` + "\n ", 0, ""},
		{"charset", "application/json; charset=utf-8", `{}`, 0, ""},
		{"no type", "", `{}`, 415, "unsupported_media_type"},
		{"form", "text/plain", `{}`, 415, "unsupported_media_type"},
		{"empty", jsonType, "", 400, "bad_request"},
		{"syntax", jsonType, `{"name":`, 400, "bad_request"},
		{"two values", jsonType, `{} {}`, 400, "bad_request"},
		{"not an object", jsonType, `[]`, 400, "bad_request"},
		{"unknown field", jsonType, `{"nope":1}`, 422, `"fields":{"nope":`},
		{"wrong type", jsonType, `{"name":1}`, 422, `"fields":{"name":`},
		{"null body", jsonType, `null`, 400, "bad_request"},
		{"string body", jsonType, `"x"`, 400, "bad_request"},
		{"no closing brace", jsonType, `{"n":1`, 400, "bad_request"},
		{"bad key", jsonType, `{1:1}`, 400, "bad_request"},
		{"extra brace", jsonType, `{}}`, 400, "bad_request"},
		{"other case", jsonType, `{"Name":"x"}`, 422, `"fields":{"Name":"field tidak dikenal"}`},
		{"repeated", jsonType, `{"name":"x","name":"y"}`, 422, `"fields":{"name":"field ganda"}`},
		{"null", jsonType, `{"name":null}`, 422, `"fields":{"name":"tidak boleh null"}`},
		{"null pointer", jsonType, `{"optional":null}`, 422, `"fields":{"optional":"tidak boleh null"}`},
		{"null time pointer", jsonType, `{"time":null}`, 422, `"fields":{"time":"tidak boleh null"}`},
		{"nullable", jsonType, `{"nullable":null}`, 0, ""},
		{"unknown nested", jsonType, `{"nested":{"y":1}}`, 422, `"fields":{"nested":`},
		{"all problems", jsonType, `{"name":1,"n":"x"}`, 422, `"fields":{"n":"tipe data salah","name":"tipe data salah"}`},
		{"too large", jsonType, `{"name":"` + strings.Repeat("x", 64) + `"}`, 413, `"max_bytes":64`},
		{"too large after the value", jsonType, `{}` + strings.Repeat(" ", 64), 413, `"max_bytes":64`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tt.body))
			r.Header.Set("Content-Type", tt.contentType)
			rec := httptest.NewRecorder()
			var v struct {
				Name string `json:"name"`
				N    int    `json:"n"`

				Optional *string         `json:"optional"`
				Nullable json.RawMessage `json:"nullable"`
				Time     *time.Time      `json:"time"`
				Nested   struct {
					X int `json:"x"`
				} `json:"nested"`
			}
			ok := DecodeJSON(rec, r, 64, &v)
			if tt.status == 0 {
				if !ok || rec.Body.Len() != 0 {
					t.Fatalf("rejected: %s", rec.Body)
				}
				if tt.name == "ok" && (v.Name != "x" || v.N != 1 || v.Optional != nil) || tt.name == "nullable" && string(v.Nullable) != "null" {
					t.Fatalf("decoded %+v", v)
				}
				return
			}
			if ok || rec.Code != tt.status || !strings.Contains(rec.Body.String(), tt.contains) {
				t.Fatalf("ok %v, got %d %s, want %d %s", ok, rec.Code, rec.Body, tt.status, tt.contains)
			}
		})
	}
}

func TestWriteInternalError(t *testing.T) {
	var log bytes.Buffer
	rec := httptest.NewRecorder()
	WriteInternalError(rec, httptest.NewRequest(http.MethodGet, "/x", nil), slog.New(slog.NewTextHandler(&log, nil)), errors.New("disk detail"))
	if rec.Code != 500 || !strings.Contains(rec.Body.String(), "internal_error") || strings.Contains(rec.Body.String(), "disk detail") {
		t.Errorf("got %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(log.String(), "disk detail") {
		t.Errorf("log: %s", log.String())
	}
}

func TestClientGoneIsNotAnError(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var log bytes.Buffer
	rec := httptest.NewRecorder()
	WriteInternalError(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/x", nil), slog.New(slog.NewTextHandler(&log, nil)), ctx.Err())
	if rec.Code != 499 || strings.Contains(log.String(), "ERROR") || !strings.Contains(log.String(), "request aborted") {
		t.Errorf("status %d, log: %s", rec.Code, log.String())
	}
}
