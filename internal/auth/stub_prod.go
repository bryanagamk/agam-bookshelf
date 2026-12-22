//go:build !dev

package auth

import "net/http"

// DevStub returns nil: only builds with the tag `dev` contain the stub.
func DevStub() func(http.Handler) http.Handler { return nil }
