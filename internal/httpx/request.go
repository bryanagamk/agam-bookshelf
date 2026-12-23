package httpx

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strings"
)

// DecodeJSON reads the JSON request body into the struct v. If the body is not
// acceptable it writes the error response and returns false:
//
//	413 larger than maxBytes, 415 not application/json, 400 not valid JSON,
//	422 a field that v does not have, or of the wrong type.
func DecodeJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, v any) bool {
	if ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || ct != "application/json" {
		WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type harus application/json.")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBytes))
	dec.DisallowUnknownFields()
	err := dec.Decode(v)
	if err == nil {
		// Only white space may follow.
		if _, err = dec.Token(); errors.Is(err, io.EOF) {
			return true
		}
	}
	var tooLarge *http.MaxBytesError
	var wrongType *json.UnmarshalTypeError
	switch {
	case errors.As(err, &tooLarge):
		WriteErrorDetails(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Data yang dikirim terlalu besar.",
			map[string]int64{"max_bytes": maxBytes})
	case errors.As(err, &wrongType) && wrongType.Field != "":
		WriteValidationError(w, map[string]string{wrongType.Field: "tipe data salah"})
	case err != nil && strings.HasPrefix(err.Error(), "json: unknown field "): // encoding/json has no type for it
		name := strings.Trim(strings.TrimPrefix(err.Error(), "json: unknown field "), `"`)
		WriteValidationError(w, map[string]string{name: "field tidak dikenal"})
	default:
		WriteError(w, http.StatusBadRequest, "bad_request", "Permintaan tidak valid.")
	}
	return false
}

// WriteValidationError answers 422 with a message for each invalid field.
func WriteValidationError(w http.ResponseWriter, fields map[string]string) {
	WriteErrorDetails(w, http.StatusUnprocessableEntity, "validation_failed", "Beberapa field tidak valid.",
		map[string]any{"fields": fields})
}

// WriteInternalError logs err and answers 500 without details.
func WriteInternalError(w http.ResponseWriter, r *http.Request, log *slog.Logger, err error) {
	log.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	WriteError(w, http.StatusInternalServerError, "internal_error", "Terjadi kesalahan pada server.")
}
