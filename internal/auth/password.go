package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/argon2"
)

// argon2id parameters: the OWASP minimum, because the server is small. They are
// stored in every hash, so changing them does not invalidate old passwords.
const (
	argonMemoryKiB = 19 * 1024
	argonTime      = 2
	argonThreads   = 1
	saltBytes      = 16
	keyBytes       = 32
)

// maxConcurrentHashes limits the memory. The garbage collector frees the 19 MiB
// of a hash only later, so the peak is about three times the memory in use:
// 100 logins at once peaked at 62 MB with 1 slot, 121 MB with 2 and 1.9 GB
// without a limit. One slot still does more than 20 logins per second.
const maxConcurrentHashes = 1

// maxQueuedHashes limits how many hashes run or wait at once, and so how long
// anybody waits: with 1 slot and 20 hashes per second (50 ms each), the last of
// 40 is done after 40 × 50 ms = 2 seconds. Without a limit, requests from many
// addresses, which the login lock does not stop, make everybody wait for as long
// as they like. Changing a password takes two hashes, so up to twice as long.
const maxQueuedHashes = 40

// busyRetryAfter is what those who are refused are told to wait. It is longer
// than the queue takes, so that they do not come back to a full one.
const busyRetryAfter = 5 * time.Second

var errBadHash = errors.New("malformed argon2id hash")

// BusyError reports that too many password checks are waiting already. It says
// nothing about the password or the account, and is not a failed attempt.
type BusyError struct{ RetryAfter time.Duration }

func (e *BusyError) Error() string { return "too many password checks are waiting" }

// Seconds is RetryAfter in whole seconds, rounded up, for the Retry-After header.
func (e *BusyError) Seconds() int { return wholeSeconds(e.RetryAfter) }

func errBusy() error { return &BusyError{RetryAfter: busyRetryAfter} }

type deriveFunc func(password, salt []byte, time, memory uint32, threads uint8, keyLen uint32) []byte

type hasher struct {
	slots  chan struct{} // those who wait get a slot in the order they came
	queue  atomic.Int32  // hashes that run or wait for a slot
	derive deriveFunc    // argon2.IDKey; a variable for tests
}

func newHasher() *hasher {
	return &hasher{slots: make(chan struct{}, maxConcurrentHashes), derive: argon2.IDKey}
}

// enter takes a place in the queue, or reports false if it is full. Leave it
// with h.queue.Add(-1).
func (h *hasher) enter() bool {
	for {
		n := h.queue.Load()
		if n >= maxQueuedHashes {
			return false
		}
		if h.queue.CompareAndSwap(n, n+1) {
			return true
		}
	}
}

// key waits for a free slot (or the end of ctx) and derives a key. If the queue
// is full it returns a *BusyError at once.
func (h *hasher) key(ctx context.Context, password string, salt []byte, time, memory uint32, threads uint8, keyLen uint32) ([]byte, error) {
	if !h.enter() {
		return nil, errBusy()
	}
	defer h.queue.Add(-1)
	select {
	case h.slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-h.slots }()
	return h.derive([]byte(password), salt, time, memory, threads, keyLen), nil
}

func (h *hasher) hash(ctx context.Context, password string) (string, error) {
	salt := make([]byte, saltBytes)
	_, _ = rand.Read(salt) // never fails
	key, err := h.key(ctx, password, salt, argonTime, argonMemoryKiB, argonThreads, keyBytes)
	if err != nil {
		return "", err
	}
	return encodeHash(salt, key), nil
}

func encodeHash(salt, key []byte) string {
	b64 := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemoryKiB, argonTime, argonThreads,
		b64.EncodeToString(salt), b64.EncodeToString(key))
}

// dummyHash is verified when the email is unknown, so that the answer takes as
// long as for a known one.
var dummyHash = encodeHash(make([]byte, saltBytes), make([]byte, keyBytes))

func (h *hasher) verify(ctx context.Context, encoded, password string) (bool, error) {
	var version int
	var memory, time uint32
	var threads uint8
	var rest string
	if _, err := fmt.Sscanf(encoded, "$argon2id$v=%d$m=%d,t=%d,p=%d$%s", &version, &memory, &time, &threads, &rest); err != nil ||
		version != argon2.Version || time == 0 || threads == 0 {
		return false, errBadHash
	}
	salt64, key64, _ := strings.Cut(rest, "$")
	salt, saltErr := base64.RawStdEncoding.DecodeString(salt64)
	want, keyErr := base64.RawStdEncoding.DecodeString(key64)
	if saltErr != nil || keyErr != nil || len(salt) == 0 || len(want) < 16 || len(want) > 64 {
		return false, errBadHash
	}
	got, err := h.key(ctx, password, salt, time, memory, threads, uint32(len(want))) //nolint:gosec // G115: at most 64
	if err != nil {
		return false, err
	}
	return subtle.ConstantTimeCompare(got, want) == 1, nil
}
