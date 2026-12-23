package auth

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestHashAndVerify(t *testing.T) {
	ctx, h := context.Background(), newHasher()
	hash, err := h.hash(ctx, "rahasia-budi-123")
	if err != nil || !strings.HasPrefix(hash, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("hash = %q, %v", hash, err)
	}
	if again, _ := h.hash(ctx, "rahasia-budi-123"); again == hash {
		t.Error("two hashes of one password are equal: no random salt")
	}
	for password, want := range map[string]bool{"rahasia-budi-123": true, "Rahasia-budi-123": false, "": false} {
		if ok, err := h.verify(ctx, hash, password); ok != want || err != nil {
			t.Errorf("verify %q = %v, %v", password, ok, err)
		}
	}
	// Made with other parameters by the reference implementation (argon2 CLI test vector).
	const other = "$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc"
	if ok, err := h.verify(ctx, other, "password"); !ok || err != nil {
		t.Errorf("reference vector: %v, %v", ok, err)
	}
}

func TestVerifyMalformedHash(t *testing.T) {
	for _, hash := range []string{
		"", "plain", "$2a$10$abc", "$argon2id$v=16$m=8,t=1,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc",
		"$argon2id$v=19$m=8,t=0,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc",
		"$argon2id$v=19$m=8,t=1,p=1$c29tZXNhbHQ", "$argon2id$v=19$m=8,t=1,p=1$c29tZXNhbHQ$", "$argon2id$v=19$m=8,t=1,p=1$!$!",
	} {
		if ok, err := newHasher().verify(context.Background(), hash, "x"); ok || !errors.Is(err, errBadHash) {
			t.Errorf("%q: %v, %v", hash, ok, err)
		}
	}
}

func TestHashesAreLimited(t *testing.T) {
	h := newHasher()
	var running, peak atomic.Int32
	h.derive = func(_, _ []byte, _, _ uint32, _ uint8, n uint32) []byte {
		if now := running.Add(1); now > peak.Load() {
			peak.Store(now)
		}
		time.Sleep(time.Millisecond)
		running.Add(-1)
		return make([]byte, n)
	}
	var wg sync.WaitGroup
	for range 30 {
		wg.Go(func() {
			if _, err := h.hash(context.Background(), "x"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if peak.Load() != maxConcurrentHashes {
		t.Errorf("%d hashes at once, want %d", peak.Load(), maxConcurrentHashes)
	}

	// Whoever waits for a slot gives up with the request.
	h.slots <- struct{}{}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := h.hash(ctx, "x"); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
}
