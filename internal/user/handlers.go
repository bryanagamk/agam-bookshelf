package user

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

const maxBody = 16 << 10

type handlers struct{ *app.Deps }

// Register adds the routes of this package below /api.
func Register(r chi.Router, d *app.Deps) {
	h := handlers{d}
	r.Post("/auth/login", h.login)
	r.Post("/auth/logout", h.logout)
	r.Group(func(r chi.Router) {
		r.Use(auth.RequireRole(auth.RoleReader))
		r.Get("/auth/me", h.me)
		r.Patch("/auth/me", h.updateMe)
		r.Patch("/auth/me/password", h.changePassword)
	})
	registerAdmin(r, d)
	registerInvitations(r, d)
}

func (h handlers) login(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	// While locked every attempt is a 429, even an invalid one.
	if err := h.Auth.CheckLock(ip); err != nil {
		h.fail(w, r, err)
		return
	}
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	if !isEmail(body.Email) { // not validEmail, which is for new accounts
		invalid["email"] = "harus berupa alamat email"
	}
	checkLength(invalid, "password", body.Password, 1)
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	u, cookie, err := h.Auth.Login(r.Context(), ip, body.Email, body.Password)
	if errors.Is(err, auth.ErrInvalidCredentials) {
		httpx.WriteError(w, http.StatusUnauthorized, "invalid_credentials", "Email atau password salah.")
		return
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	profile, err := get(r.Context(), h.DB.Read(), u.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	auth.SetCookie(w, cookie)
	writeUser(w, map[string]User{"user": profile})
}

func (h handlers) logout(w http.ResponseWriter, r *http.Request) {
	cookie, err := h.Auth.Logout(r)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	auth.SetCookie(w, cookie)
	w.WriteHeader(http.StatusNoContent)
}

func (h handlers) me(w http.ResponseWriter, r *http.Request) {
	u, _ := auth.CurrentUser(r.Context())
	profile, err := get(r.Context(), h.DB.Read(), u.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeUser(w, profile)
}

func (h handlers) updateMe(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DisplayName *string `json:"display_name"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	if body.DisplayName == nil {
		invalid["display_name"] = "wajib diisi"
	}
	checkDisplayName(invalid, body.DisplayName)
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	u, _ := auth.CurrentUser(r.Context())
	var old, profile User
	err := h.DB.Write(r.Context(), func(tx *sql.Tx) (err error) {
		if old, err = get(r.Context(), tx, u.ID); err != nil { // no row if the user was deleted
			return err
		}
		if _, err := tx.ExecContext(r.Context(), "UPDATE users SET display_name = ? WHERE id = ?", *body.DisplayName, u.ID); err != nil {
			return err
		}
		profile, err = get(r.Context(), tx, u.ID)
		return err
	})
	if err != nil {
		h.fail(w, r, err)
		return
	}
	h.auditUpdate(r, old, profile)
	writeUser(w, profile)
}

// auditUpdate logs which fields of a user changed, if any did. The new role is
// the only value: display names are personal data.
func (h handlers) auditUpdate(r *http.Request, old, updated User) {
	var fields []string
	attrs := []any{"user_id", updated.ID}
	if old.DisplayName != updated.DisplayName {
		fields = append(fields, "display_name")
	}
	if old.Role != updated.Role {
		fields = append(fields, "role")
		attrs = append(attrs, "role", updated.Role)
	}
	if len(fields) > 0 {
		audit.Log(r.Context(), h.Logger, "update_user", append(attrs, "fields", fields)...)
	}
}

func (h handlers) changePassword(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	invalid := map[string]string{}
	checkLength(invalid, "current_password", body.Current, 1)
	checkLength(invalid, "new_password", body.New, minPassword)
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	err := h.Auth.ChangePassword(r.Context(), body.Current, body.New)
	var locked *auth.LockedError
	switch {
	case errors.As(err, &locked):
		writeLocked(w, locked, "Password saat ini terlalu sering salah.")
	case errors.Is(err, auth.ErrInvalidCredentials):
		httpx.WriteValidationError(w, map[string]string{"current_password": "password saat ini salah"})
	case err != nil:
		h.fail(w, r, err)
	default:
		u, _ := auth.CurrentUser(r.Context())
		audit.Log(r.Context(), h.Logger, "change_password", "user_id", u.ID)
		w.WriteHeader(http.StatusNoContent)
	}
}

// checkLength adds an error to invalid if a password is too short or too long.
func checkLength(invalid map[string]string, field, password string, minimum int) {
	if n := utf8.RuneCountInString(password); n < minimum || n > maxPassword {
		invalid[field] = fmt.Sprintf("harus %d sampai %d karakter", minimum, maxPassword)
	}
}

// checkDisplayName cleans name and adds an error to invalid if it is not
// acceptable. nil means that it was left out.
func checkDisplayName(invalid map[string]string, name *string) {
	if name == nil {
		return
	}
	if problem := textline.Clean(name, 1, maxDisplayName); problem != "" {
		invalid["display_name"] = problem
	}
}

func writeUser(w http.ResponseWriter, v any) {
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, http.StatusOK, v)
}

// fail answers the errors that several endpoints have in common.
func (h handlers) fail(w http.ResponseWriter, r *http.Request, err error) {
	var locked *auth.LockedError
	var busy *auth.BusyError
	switch {
	case errors.As(err, &locked):
		writeLocked(w, locked, "Terlalu banyak percobaan login.")
	case errors.As(err, &busy):
		seconds := busy.Seconds()
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		httpx.WriteErrorDetails(w, http.StatusServiceUnavailable, "server_busy", "Server sedang sibuk. Coba lagi sebentar lagi.",
			map[string]int{"retry_after_seconds": seconds})
	case errors.Is(err, auth.ErrNoUser), errors.Is(err, sql.ErrNoRows):
		// The user was deleted after the session was checked.
		auth.WriteUnauthorized(w)
	default:
		httpx.WriteInternalError(w, r, h.Logger, err)
	}
}

// writeLocked answers 429. reason is a sentence for the user.
func writeLocked(w http.ResponseWriter, locked *auth.LockedError, reason string) {
	seconds := locked.Seconds()
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	httpx.WriteErrorDetails(w, http.StatusTooManyRequests, "rate_limited",
		fmt.Sprintf("%s Coba lagi dalam %d menit.", reason, (seconds+59)/60),
		map[string]int{"retry_after_seconds": seconds})
}
