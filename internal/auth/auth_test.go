package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCurrentUser(t *testing.T) {
	if u, ok := CurrentUser(context.Background()); ok {
		t.Fatalf("empty context has user %+v", u)
	}
	want := User{ID: 7, Role: RoleAdmin}
	if u, ok := CurrentUser(WithUser(context.Background(), want)); !ok || u != want || !u.IsAdmin() {
		t.Fatalf("got %+v, %v", u, ok)
	}
}

func TestRequireRole(t *testing.T) {
	tests := []struct {
		name     string
		user     *User
		required Role
		status   int
		code     string
	}{
		{"anonymous", nil, RoleReader, 401, "unauthorized"},
		{"anonymous admin route", nil, RoleAdmin, 401, "unauthorized"},
		{"reader", &User{1, RoleReader}, RoleReader, 204, ""},
		{"reader on admin route", &User{1, RoleReader}, RoleAdmin, 403, "forbidden"},
		{"admin", &User{1, RoleAdmin}, RoleAdmin, 204, ""},
		{"admin on reader route", &User{1, RoleAdmin}, RoleReader, 204, ""},
		{"contributor", &User{1, RoleContributor}, RoleContributor, 204, ""},
		{"contributor on reader route", &User{1, RoleContributor}, RoleReader, 204, ""},
		{"contributor on admin route", &User{1, RoleContributor}, RoleAdmin, 403, "forbidden"},
		{"reader on contributor route", &User{1, RoleReader}, RoleContributor, 403, "forbidden"},
		{"admin on contributor route", &User{1, RoleAdmin}, RoleContributor, 204, ""},
		{"unknown role", &User{1, "owner"}, RoleReader, 403, "forbidden"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := RequireRole(tt.required)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			}))
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			if tt.user != nil {
				r = r.WithContext(WithUser(r.Context(), *tt.user))
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, r)
			if rec.Code != tt.status || !strings.Contains(rec.Body.String(), tt.code) {
				t.Fatalf("got %d %s, want %d %s", rec.Code, rec.Body, tt.status, tt.code)
			}
		})
	}

	defer func() {
		if recover() == nil {
			t.Error("RequireRole with an unknown role did not panic")
		}
	}()
	RequireRole("owner")
}
