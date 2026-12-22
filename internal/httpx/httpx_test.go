package httpx

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWriteError(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteError(rec, http.StatusNotFound, "not_found", "nope")
	if rec.Code != http.StatusNotFound || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("got %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	if got, want := strings.TrimSpace(rec.Body.String()), `{"error":{"code":"not_found","message":"nope"}}`; got != want {
		t.Fatalf("body = %s, want %s", got, want)
	}
}

func TestWriteErrorDetails(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteErrorDetails(rec, http.StatusBadRequest, "invalid", "bad", map[string]string{"title": "required"})
	if got, want := strings.TrimSpace(rec.Body.String()), `{"error":{"code":"invalid","message":"bad","details":{"title":"required"}}}`; got != want {
		t.Fatalf("body = %s, want %s", got, want)
	}
}

func TestWriteJSON(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteJSON(rec, http.StatusCreated, map[string]int{"id": 1})
	if rec.Code != http.StatusCreated || strings.TrimSpace(rec.Body.String()) != `{"id":1}` {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
}

func TestRequestID(t *testing.T) {
	if id := RequestID(context.Background()); id != "" {
		t.Fatalf("empty context has id %q", id)
	}
	if id := RequestID(WithRequestID(context.Background(), "req-1")); id != "req-1" {
		t.Fatalf("id = %q, want req-1", id)
	}
}
