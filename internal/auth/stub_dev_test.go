//go:build dev

package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDevStub(t *testing.T) {
	tests := []struct {
		header string
		want   User // zero = unauthenticated
		status int
	}{
		{"", User{}, 200},
		{"1:admin", User{1, RoleAdmin}, 200},
		{"42:reader", User{42, RoleReader}, 200},
		{"1", User{}, 400},
		{"0:admin", User{}, 400},
		{"x:admin", User{}, 400},
		{"1:owner", User{}, 400},
	}
	for _, tt := range tests {
		var got User
		h := DevStub()(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			got, _ = CurrentUser(r.Context())
		}))
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("X-Dev-User", tt.header)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if got != tt.want || rec.Code != tt.status {
			t.Errorf("%q: got %+v %d, want %+v %d", tt.header, got, rec.Code, tt.want, tt.status)
		}
	}
}
