// Package auth defines who the current user is and who may call a route.
//
// An authenticator middleware (Service.Authenticate for the session cookie,
// Service.BasicAuth for OPDS, or the stub in builds tagged `dev`) puts the User
// into the request context with WithUser. Feature packages only use CurrentUser and RequireRole:
//
//	r.With(auth.RequireRole(auth.RoleAdmin)).Patch("/books/{bookId}", h)
//	u, ok := auth.CurrentUser(r.Context())
//
// Tests of feature packages inject a user with WithUser; they do not need the
// dev stub. This is an infrastructure package: it must not import feature
// packages such as internal/user.
package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

// Role is a user role, as stored in users.role.
type Role string

// Roles. Each may do everything the one before it may do.
const (
	RoleReader      Role = "reader"
	RoleContributor Role = "contributor" // uploads books and manages those (PRD D39)
	RoleAdmin       Role = "admin"
)

var ranks = map[Role]int{RoleReader: 1, RoleContributor: 2, RoleAdmin: 3}

// Valid reports whether r is a known role.
func (r Role) Valid() bool { return ranks[r] > 0 }

func (r Role) satisfies(required Role) bool {
	return r.Valid() && required.Valid() && ranks[r] >= ranks[required]
}

// User is the authenticated caller.
type User struct {
	ID   int64
	Role Role
}

// IsAdmin reports whether the user is an admin.
func (u User) IsAdmin() bool { return u.Role == RoleAdmin }

type userKey struct{}

// WithUser returns a context carrying the authenticated user.
func WithUser(ctx context.Context, u User) context.Context {
	return context.WithValue(ctx, userKey{}, u)
}

// CurrentUser returns the authenticated user; ok is false when the request is
// not authenticated.
func CurrentUser(ctx context.Context) (u User, ok bool) {
	u, ok = ctx.Value(userKey{}).(User)
	return u, ok
}

// RequireRole answers 401 to unauthenticated requests and 403 to users
// without the role. RequireRole(RoleReader) admits every logged-in user.
// It panics on an unknown role, which is a programming error.
func RequireRole(role Role) func(http.Handler) http.Handler {
	if !role.Valid() {
		panic("auth: RequireRole with unknown role " + string(role))
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			u, ok := CurrentUser(r.Context())
			switch {
			case !ok:
				WriteUnauthorized(w)
			case !u.Role.satisfies(role):
				httpx.WriteError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses untuk tindakan ini.")
			default:
				next.ServeHTTP(w, r)
			}
		})
	}
}

// WriteUnauthorized answers 401 to a request without a valid login.
func WriteUnauthorized(w http.ResponseWriter) {
	httpx.WriteError(w, http.StatusUnauthorized, "unauthorized", "Silakan login terlebih dahulu.")
}

// CheckUser returns ErrNoUser if the current user no longer exists. The user may
// have been deleted since the request was authenticated. Call it in the
// transaction that stores data of the user, which would otherwise fail with a
// foreign key error, and answer with WriteUnauthorized.
func CheckUser(ctx context.Context, tx *sql.Tx) error {
	u, _ := CurrentUser(ctx)
	err := FindUser(ctx, tx, u.ID)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNoUser
	}
	return err
}

// FindUser returns sql.ErrNoRows if no user has this id. It is for requests about
// another user; for the current one there is CheckUser.
func FindUser(ctx context.Context, q db.Queryer, id int64) error {
	var found bool
	return q.QueryRowContext(ctx, "SELECT 1 FROM users WHERE id = ?", id).Scan(&found)
}
