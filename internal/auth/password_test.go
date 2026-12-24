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

func waitFor(t *testing.T, what string, condition func() bool) {
	t.Helper()
	for deadline := time.Now().Add(30 * time.Second); !condition(); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timeout: %s", what)
		}
	}
}

// block makes all hashes wait until resume is called.
func (h *hasher) block(t *testing.T) (resume func()) {
	derive, gate := h.derive, make(chan struct{})
	h.derive = func(password, salt []byte, time, memory uint32, threads uint8, n uint32) []byte {
		<-gate
		return derive(password, salt, time, memory, threads, n)
	}
	resume = sync.OnceFunc(func() { close(gate) })
	t.Cleanup(resume)
	return resume
}

// fill takes n places in the queue. Each ends with an error in results when the
// queue moves on or ctx ends.
func (h *hasher) fill(ctx context.Context, t *testing.T, n int) (results chan error) {
	t.Helper()
	results = make(chan error, n)
	want := h.queue.Load() + int32(n)
	for range n {
		go func() {
			_, err := h.hash(ctx, "x")
			results <- err
		}()
	}
	waitFor(t, "the queue is filled", func() bool { return h.queue.Load() == want })
	return results
}

func TestQueueIsLimited(t *testing.T) {
	h := newHasher()
	h.derive = func(_, _ []byte, _, _ uint32, _ uint8, n uint32) []byte { return make([]byte, n) }
	resume := h.block(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// 1 hash runs, 10 wait for good and the others will give up.
	staying := h.fill(context.Background(), t, 11)
	leaving := h.fill(ctx, t, maxQueuedHashes-11)

	// All of these return although no hash can finish.
	var refused atomic.Int32
	var wg sync.WaitGroup
	for range 100 {
		wg.Go(func() {
			var busy *BusyError
			if _, err := h.hash(context.Background(), "x"); errors.As(err, &busy) && busy.Seconds() == 5 {
				refused.Add(1)
			}
		})
	}
	wg.Wait()
	if refused.Load() != 100 || h.queue.Load() != maxQueuedHashes {
		t.Errorf("%d of 100 refused, %d in the queue", refused.Load(), h.queue.Load())
	}

	// Places of requests that gave up are free again.
	cancel()
	for range maxQueuedHashes - 11 {
		if err := <-leaving; !errors.Is(err, context.Canceled) {
			t.Errorf("err = %v", err)
		}
	}
	late := h.fill(context.Background(), t, maxQueuedHashes-11)
	resume()
	for range 11 {
		if err := <-staying; err != nil {
			t.Errorf("in the queue: %v", err)
		}
	}
	for range maxQueuedHashes - 11 {
		if err := <-late; err != nil {
			t.Errorf("after others gave up: %v", err)
		}
	}
	if n := h.queue.Load(); n != 0 {
		t.Errorf("%d places are still taken", n)
	}
}

// The limit holds exactly when many ask for the last places at once.
func TestQueueLimitIsExact(t *testing.T) {
	for range 50 {
		h := newHasher()
		var entered atomic.Int32
		var wg sync.WaitGroup
		for range 4 * maxQueuedHashes {
			wg.Go(func() {
				if h.enter() {
					entered.Add(1)
				}
			})
		}
		wg.Wait()
		if entered.Load() != maxQueuedHashes || h.queue.Load() != maxQueuedHashes {
			t.Fatalf("%d entered, queue %d, want %d", entered.Load(), h.queue.Load(), maxQueuedHashes)
		}
	}
}
