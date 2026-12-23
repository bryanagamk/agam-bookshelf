package httpx

import (
	"bytes"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
			}
			ok := DecodeJSON(rec, r, 64, &v)
			if tt.status == 0 {
				if !ok || rec.Body.Len() != 0 {
					t.Fatalf("rejected: %s", rec.Body)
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
