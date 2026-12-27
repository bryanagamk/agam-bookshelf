package catalog

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"strings"
)

// ErrCursor reports a cursor that is malformed or was issued for a different
// query.
var ErrCursor = errors.New("invalid cursor")

// maxCursorLen is the limit of the API contract: 384 bytes before the encoding.
// Sort keys are at most keyRunes characters (320 bytes) and a few more bytes, or
// limited in bytes as in bySeries, so issued cursors stay below it.
const maxCursorLen = 512

// keyRunes is how many characters of a title or name take part in sorting. Rows
// that agree on all of them are ordered by id. Without a limit, the key of a long
// title would not fit in a cursor.
const keyRunes = 80

const fingerprintLen = 8

// cursor is the position after the last row of a page.
type cursor struct {
	key string // sort key of that row; its format depends on the sort order
	id  uint64 // tie-break
}

// fingerprint identifies the query that a cursor belongs to.
func fingerprint(parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		// The length keeps ("ab", "c") and ("a", "bc") apart.
		h.Write(binary.AppendUvarint(nil, uint64(len(p))))
		h.Write([]byte(p))
	}
	return string(h.Sum(nil)[:fingerprintLen])
}

func (c cursor) encode(fingerprint string) string {
	b := binary.AppendUvarint([]byte(fingerprint), c.id)
	return base64.RawURLEncoding.EncodeToString(append(b, c.key...))
}

// decodeCursor returns nil for the empty string, which is the first page.
func decodeCursor(s, fingerprint string) (*cursor, error) {
	if s == "" {
		return nil, nil
	}
	if len(s) > maxCursorLen {
		return nil, ErrCursor
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(s)
	if err != nil {
		return nil, ErrCursor
	}
	rest, ok := strings.CutPrefix(string(b), fingerprint)
	if !ok {
		return nil, ErrCursor
	}
	id, n := binary.Uvarint([]byte(rest))
	if n <= 0 {
		return nil, ErrCursor
	}
	return &cursor{key: rest[n:], id: id}, nil
}
