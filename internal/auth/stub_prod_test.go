//go:build !dev

package auth

import "testing"

func TestNoDevStubInProduction(t *testing.T) {
	if DevStub() != nil {
		t.Fatal("DevStub must be nil without the build tag dev")
	}
}

func TestSecureCookieInProduction(t *testing.T) {
	if !sessionCookie("x").Secure {
		t.Fatal("the session cookie must be Secure without the build tag dev")
	}
}
