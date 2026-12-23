//go:build !dev

package auth

import "net/http"

func relaxCookie(*http.Cookie) {} // stays Secure

// DevStub returns nil: only builds with the tag `dev` contain the stub.
func DevStub() func(http.Handler) http.Handler { return nil }
