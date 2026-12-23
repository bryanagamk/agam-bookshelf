package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"reflect"
	"strings"
)

// DecodeJSON reads the JSON object in the request body into the struct that v
// points to. If the body is not acceptable it writes the error response and
// returns false:
//
//	413 larger than maxBytes, 415 not application/json, 400 not a JSON object,
//	422 a field that is unknown, repeated, null or of the wrong type.
//
// Names must match the json tags exactly, unlike in encoding/json. Embedded
// structs are not supported. Inside nested objects only the rules of
// encoding/json apply, but unknown fields are refused there too.
//
// Use a pointer for an optional field: nil then always means that it was left
// out, because null is refused. A field that may be null needs a type with an
// UnmarshalJSON method, such as json.RawMessage, which receives the null.
// A plain time.Time has one as well, and ignores the null: use *time.Time, also
// for a required time.
func DecodeJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, v any) bool {
	if ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || ct != "application/json" {
		WriteError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type harus application/json.")
		return false
	}
	invalid, err := decodeObject(http.MaxBytesReader(w, r.Body, maxBytes), reflect.ValueOf(v).Elem())
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		WriteErrorDetails(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Data yang dikirim terlalu besar.",
			map[string]int64{"max_bytes": maxBytes})
	case err != nil:
		WriteError(w, http.StatusBadRequest, "bad_request", "Permintaan tidak valid.")
	case len(invalid) > 0:
		WriteValidationError(w, invalid)
	default:
		return true
	}
	return false
}

var errNotObject = errors.New("not a single JSON object")

// decodeObject returns the invalid fields, or an error if the body is no object.
func decodeObject(body io.Reader, target reflect.Value) (invalid map[string]string, err error) {
	fields := map[string]reflect.Value{}
	for i := range target.NumField() {
		name, _, _ := strings.Cut(target.Type().Field(i).Tag.Get("json"), ",")
		fields[name] = target.Field(i)
	}
	dec := json.NewDecoder(body)
	if start, err := dec.Token(); err != nil || start != json.Delim('{') {
		return nil, errors.Join(errNotObject, err)
	}
	invalid, seen := map[string]string{}, map[string]bool{}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return nil, err
		}
		name, _ := key.(string) // Token accepts no other keys
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return nil, err
		}
		field, known := fields[name]
		switch {
		case !known:
			invalid[name] = "field tidak dikenal"
		case seen[name]:
			invalid[name] = "field ganda"
		default:
			if problem := decodeField(value, field); problem != "" {
				invalid[name] = problem
			}
		}
		seen[name] = true
	}
	if _, err := dec.Token(); err != nil { // the closing brace
		return nil, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) { // only white space may follow
		return nil, errors.Join(errNotObject, err)
	}
	return invalid, nil
}

func decodeField(value json.RawMessage, field reflect.Value) (problem string) {
	target := field.Addr().Interface()
	if _, ok := target.(json.Unmarshaler); !ok && string(value) == "null" {
		return "tidak boleh null"
	}
	dec := json.NewDecoder(bytes.NewReader(value))
	dec.DisallowUnknownFields()
	if err := dec.Decode(target); err != nil {
		return "tipe data salah"
	}
	return ""
}

// WriteValidationError answers 422 with a message for each invalid field.
func WriteValidationError(w http.ResponseWriter, fields map[string]string) {
	WriteErrorDetails(w, http.StatusUnprocessableEntity, "validation_failed", "Beberapa field tidak valid.",
		map[string]any{"fields": fields})
}

// statusClientGone is the status that nginx logs when the client disconnected
// before the answer. Nobody receives it; it keeps these requests apart from
// server errors in the access log.
const statusClientGone = 499

// WriteInternalError logs err and answers 500 without details. If the client has
// disconnected, which makes database calls fail, that is not logged as an error.
func WriteInternalError(w http.ResponseWriter, r *http.Request, log *slog.Logger, err error) {
	if r.Context().Err() != nil {
		log.InfoContext(r.Context(), "request aborted", "method", r.Method, "path", r.URL.Path, "err", err)
		w.WriteHeader(statusClientGone)
		return
	}
	log.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	WriteError(w, http.StatusInternalServerError, "internal_error", "Terjadi kesalahan pada server.")
}
