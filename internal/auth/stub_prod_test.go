//go:build !dev

package auth

import "testing"

func TestNoDevStubInProduction(t *testing.T) {
	if DevStub() != nil {
		t.Fatal("DevStub must be nil without the build tag dev")
	}
}
