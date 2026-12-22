package config

import "log/slog"

const redacted = "[REDACTED]"

// Secret is a string that never prints its value: fmt, slog and encoding/json
// all show "[REDACTED]" (or "" when unset). Call Reveal where the value is
// really needed.
type Secret string

// Reveal returns the plain value. Never log the result.
func (s Secret) Reveal() string { return string(s) }

// String implements fmt.Stringer.
func (s Secret) String() string {
	if s == "" {
		return ""
	}
	return redacted
}

// GoString implements fmt.GoStringer (%#v).
func (s Secret) GoString() string { return s.String() }

// MarshalText implements encoding.TextMarshaler (used by encoding/json).
func (s Secret) MarshalText() ([]byte, error) { return []byte(s.String()), nil }

// LogValue implements slog.LogValuer.
func (s Secret) LogValue() slog.Value { return slog.StringValue(s.String()) }
