package user

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

var (
	errNotFound  = errors.New("user not found")
	errNotAdmin  = errors.New("the current user is no longer an admin")
	errDuplicate = errors.New("email already registered")
	errLastAdmin = errors.New("this is the last admin")
	errCursor    = errors.New("invalid cursor")
)

const defaultLimit, maxLimit = 24, 100

// adminHandlers serves /users, where admins manage the accounts.
type adminHandlers struct {
	handlers
	// hashing is held while a password is hashed for an admin. A login then waits
	// for one of these hashes at most, however many requests an admin sends.
	hashing chan struct{}
}

// registerAdmin adds the routes below /api/users.
func registerAdmin(r chi.Router, d *app.Deps) {
	h := adminHandlers{handlers{d}, make(chan struct{}, 1)}
	r = r.With(auth.RequireRole(auth.RoleAdmin))
	r.Get("/users", h.list)
	r.Post("/users", h.create)
	r.Get("/users/{userId}", h.get)
	r.Patch("/users/{userId}", h.update)
	r.Delete("/users/{userId}", h.remove)
	r.Post("/users/{userId}/reset-password", h.resetPassword)
}

func (h adminHandlers) list(w http.ResponseWriter, r *http.Request) {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Parameter URL tidak bisa dibaca.")
		return
	}
	limit := defaultLimit
	if s := query.Get("limit"); s != "" {
		limit, err = strconv.Atoi(s)
		if errors.Is(err, strconv.ErrSyntax) {
			httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Parameter limit harus berupa angka.")
			return
		}
		if err != nil || limit < 1 || limit > maxLimit {
			httpx.WriteValidationError(w, map[string]string{"limit": fmt.Sprintf("harus antara 1 dan %d", maxLimit)})
			return
		}
	}
	page, err := list(r.Context(), h.DB.Read(), query.Get("cursor"), limit)
	h.respond(w, r, err, http.StatusOK, page)
}

func (h adminHandlers) create(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email       string     `json:"email"`
		Password    string     `json:"password"`
		DisplayName *string    `json:"display_name"`
		Role        *auth.Role `json:"role"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	email := checkAccount(invalid, body.Email, body.Password, &body.DisplayName)
	checkRole(invalid, body.Role)
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	role := auth.RoleReader
	if body.Role != nil {
		role = *body.Role
	}

	hash, err := h.hash(r.Context(), body.Password)
	var u User
	if err == nil {
		err = h.write(r.Context(), func(tx *sql.Tx) (err error) {
			u, err = insert(r.Context(), tx, newAccount{email, *body.DisplayName, hash, role, true})
			return err
		})
	}
	if err == nil {
		audit.Log(r.Context(), h.Logger, "create_user", "user_id", u.ID, "role", u.Role)
		w.Header().Set("Location", fmt.Sprintf("/api/users/%d", u.ID))
	}
	h.respond(w, r, err, http.StatusCreated, u)
}

// checkAccount adds what is wrong with a new account to invalid. It returns the
// email as it is stored, and sets the display name if that was left out.
func checkAccount(invalid map[string]string, email, password string, displayName **string) string {
	email = auth.NormalizeEmail(email)
	if !validEmail(email) {
		invalid["email"] = "harus berupa alamat email"
	} else if *displayName == nil {
		name := defaultDisplayName(email)
		*displayName = &name
	}
	checkLength(invalid, "password", password, minPassword)
	checkDisplayName(invalid, *displayName)
	return email
}

type newAccount struct {
	email, displayName, hash string
	role                     auth.Role
	suggestChange            bool // of the password, because somebody else chose it (PRD D27)
}

// insert adds a user, or returns errDuplicate.
func insert(ctx context.Context, tx *sql.Tx, a newAccount) (User, error) {
	// Emails of older accounts may be stored in the other form of accents.
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM users WHERE email IN (?, ?))",
		a.email, norm.NFD.String(a.email)).Scan(&exists); err != nil {
		return User{}, err
	}
	if exists {
		return User{}, errDuplicate
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO users (email, display_name, password_hash, role, password_change_suggested)
		VALUES (?, ?, ?, ?, ?)`, a.email, a.displayName, a.hash, a.role, a.suggestChange)
	if err != nil {
		return User{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return User{}, err
	}
	return get(ctx, tx, id)
}

func (h adminHandlers) get(w http.ResponseWriter, r *http.Request) {
	u, err := target(r.Context(), h.DB.Read(), pathID(r))
	h.respond(w, r, err, http.StatusOK, u)
}

func (h adminHandlers) update(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DisplayName *string    `json:"display_name"`
		Role        *auth.Role `json:"role"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	checkDisplayName(invalid, body.DisplayName)
	checkRole(invalid, body.Role)
	if body.DisplayName == nil && body.Role == nil {
		invalid["display_name"] = "isi display_name atau role"
	}
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	var old, u User
	err := h.write(r.Context(), func(tx *sql.Tx) (err error) {
		if old, err = target(r.Context(), tx, pathID(r)); err != nil {
			return err
		}
		if body.Role != nil && *body.Role != auth.RoleAdmin {
			if err := checkNotLastAdmin(r.Context(), tx, old); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE users SET display_name = coalesce(?, display_name), role = coalesce(?, role)
			WHERE id = ?`, body.DisplayName, body.Role, old.ID); err != nil {
			return err
		}
		u, err = get(r.Context(), tx, old.ID)
		return err
	})
	if err == nil {
		h.auditUpdate(r, old, u)
	}
	h.respond(w, r, err, http.StatusOK, u)
}

func (h adminHandlers) remove(w http.ResponseWriter, r *http.Request) {
	var u User
	err := h.write(r.Context(), func(tx *sql.Tx) (err error) {
		if u, err = target(r.Context(), tx, pathID(r)); err != nil {
			return err
		}
		if err := checkNotLastAdmin(r.Context(), tx, u); err != nil {
			return err
		}
		return db.DeleteUser(r.Context(), tx, u.ID)
	})
	if err == nil {
		audit.Log(r.Context(), h.Logger, "delete_user", "user_id", u.ID)
	}
	h.respond(w, r, err, http.StatusNoContent, nil)
}

func (h adminHandlers) resetPassword(w http.ResponseWriter, r *http.Request) {
	var body struct {
		New string `json:"new_password"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	checkLength(invalid, "new_password", body.New, minPassword)
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	admin, _ := auth.CurrentUser(r.Context())
	u, err := target(r.Context(), h.DB.Read(), pathID(r)) // before the slow hash
	var hash string
	if err == nil {
		hash, err = h.hash(r.Context(), body.New)
	}
	if err == nil {
		err = h.write(r.Context(), func(tx *sql.Tx) error {
			if _, err := target(r.Context(), tx, u.ID); err != nil {
				return err
			}
			// Admins who reset their own password chose it themselves (PRD D27).
			if _, err := tx.ExecContext(r.Context(), "UPDATE users SET password_hash = ?, password_change_suggested = ? WHERE id = ?",
				hash, u.ID != admin.ID, u.ID); err != nil {
				return err
			}
			_, err := tx.ExecContext(r.Context(), "DELETE FROM sessions WHERE user_id = ?", u.ID)
			return err
		})
	}
	if err == nil {
		audit.Log(r.Context(), h.Logger, "reset_password", "user_id", u.ID)
	}
	h.respond(w, r, err, http.StatusNoContent, nil)
}

// hash hashes a password for an admin. Do not call it inside db.Write.
func (h adminHandlers) hash(ctx context.Context, password string) (string, error) {
	select {
	case h.hashing <- struct{}{}:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	defer func() { <-h.hashing }()
	return h.Auth.HashPassword(ctx, password)
}

// write runs fn in a write transaction in which the current user is still an
// admin: another admin may have deleted or demoted them since the request was
// authenticated.
func (h adminHandlers) write(ctx context.Context, fn func(tx *sql.Tx) error) error {
	return h.DB.Write(ctx, func(tx *sql.Tx) error {
		current, _ := auth.CurrentUser(ctx)
		u, err := get(ctx, tx, current.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return auth.ErrNoUser
		}
		if err != nil {
			return err
		}
		if u.Role != auth.RoleAdmin {
			return errNotAdmin
		}
		return fn(tx)
	})
}

// respond writes v, or the error response if err is not nil.
func (h adminHandlers) respond(w http.ResponseWriter, r *http.Request, err error, status int, v any) {
	switch {
	case errors.Is(err, errNotFound):
		httpx.WriteError(w, http.StatusNotFound, "not_found", "Data tidak ditemukan.")
	case errors.Is(err, errNotAdmin):
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses untuk tindakan ini.")
	case errors.Is(err, errLastAdmin):
		httpx.WriteError(w, http.StatusConflict, "last_admin", "Admin terakhir tidak dapat dihapus atau diturunkan rolenya.")
	case errors.Is(err, errCursor):
		httpx.WriteError(w, http.StatusBadRequest, "bad_request", "Cursor tidak valid. Muat ulang dari halaman pertama.")
	case errors.Is(err, errDuplicate):
		httpx.WriteErrorDetails(w, http.StatusConflict, "duplicate", "Email sudah terdaftar.", map[string]string{"field": "email"})
	case err != nil:
		h.fail(w, r, err)
	case status == http.StatusNoContent:
		w.WriteHeader(status)
	default:
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteJSON(w, status, v)
	}
}

// target returns the user that a request is about, or errNotFound.
func target(ctx context.Context, q db.Queryer, id int64) (User, error) {
	u, err := get(ctx, q, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = errNotFound
	}
	return u, err
}

// checkNotLastAdmin returns errLastAdmin if there would be no admin without u.
// Call it in the transaction that deletes or demotes u.
func checkNotLastAdmin(ctx context.Context, tx *sql.Tx, u User) error {
	if u.Role != auth.RoleAdmin {
		return nil
	}
	var others bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM users WHERE role = ? AND id <> ?)", auth.RoleAdmin, u.ID).Scan(&others)
	if err == nil && !others {
		err = errLastAdmin
	}
	return err
}

// userPage is the UserPage schema of the API.
type userPage struct {
	Items      []User  `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// list returns the users after cursor in the order of their ids.
func list(ctx context.Context, q db.Queryer, cursor string, limit int) (page userPage, err error) {
	after, err := decodeCursor(cursor)
	if err != nil {
		return page, err
	}
	rows, err := q.QueryContext(ctx, selectUser+" WHERE id > ? ORDER BY id LIMIT ?", after, limit+1)
	if err != nil {
		return page, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	page.Items = []User{}
	for rows.Next() {
		u, err := scan(rows)
		if err != nil {
			return page, err
		}
		page.Items = append(page.Items, u)
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		next := encodeCursor(page.Items[limit-1].ID)
		page.NextCursor = &next
	}
	return page, rows.Err()
}

// cursorPrefix tells a cursor of listUsers from those of other lists.
const cursorPrefix = "users:"

func encodeCursor(id int64) string {
	return base64.RawURLEncoding.EncodeToString([]byte(cursorPrefix + strconv.FormatInt(id, 10)))
}

// decodeCursor returns the id after which the page starts.
func decodeCursor(s string) (int64, error) {
	if s == "" {
		return 0, nil
	}
	b, err := base64.RawURLEncoding.DecodeString(s)
	digits, ok := strings.CutPrefix(string(b), cursorPrefix)
	if err != nil || !ok {
		return 0, errCursor
	}
	id, err := strconv.ParseInt(digits, 10, 64)
	if err != nil || encodeCursor(id) != s {
		return 0, errCursor
	}
	return id, nil
}

// pathID returns 0, which no user has, if the parameter is not an id.
func pathID(r *http.Request) int64 {
	id, err := strconv.ParseInt(chi.URLParam(r, "userId"), 10, 64)
	if err != nil {
		return 0
	}
	return id
}

func checkRole(invalid map[string]string, role *auth.Role) {
	if role != nil && !role.Valid() {
		invalid["role"] = "harus admin, contributor, atau reader"
	}
}
