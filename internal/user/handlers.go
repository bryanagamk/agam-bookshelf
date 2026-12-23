package user

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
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
	if !validEmail(body.Email) {
		invalid["email"] = "harus berupa alamat email"
	}
	checkLength(invalid, "password", body.Password, 1)
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	u, cookie, err := h.Auth.Login(r.Context(), ip, normalizeEmail(body.Email), body.Password)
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
	var profile User
	err := h.DB.Write(r.Context(), func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(r.Context(), "UPDATE users SET display_name = ? WHERE id = ?", *body.DisplayName, u.ID); err != nil {
			return err
		}
		var err error
		profile, err = get(r.Context(), tx, u.ID) // no row if the user was deleted
		return err
	})
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeUser(w, profile)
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
		w.WriteHeader(http.StatusNoContent)
	}
}

// checkLength adds an error to invalid if a password is too short or too long.
func checkLength(invalid map[string]string, field, password string, minimum int) {
	if n := utf8.RuneCountInString(password); n < minimum || n > maxPassword {
		invalid[field] = fmt.Sprintf("harus %d sampai %d karakter", minimum, maxPassword)
	}
}

// checkDisplayName trims name, stores accents in one form (NFC) and adds an error
// to invalid if the name is not acceptable. nil means that it was left out.
func checkDisplayName(invalid map[string]string, name *string) {
	if name == nil {
		return
	}
	*name = strings.TrimSpace(norm.NFC.String(*name))
	switch {
	case strings.ContainsFunc(*name, unicode.IsControl):
		invalid["display_name"] = "tidak boleh berisi baris baru atau karakter kontrol"
	case !strings.ContainsFunc(*name, visibleRune):
		invalid["display_name"] = "tidak boleh kosong"
	case utf8.RuneCountInString(*name) > maxDisplayName:
		invalid["display_name"] = fmt.Sprintf("maksimal %d karakter", maxDisplayName)
	}
}

// visibleRune reports false for spaces, zero-width characters and lone accents.
func visibleRune(r rune) bool { return unicode.In(r, unicode.L, unicode.N, unicode.P, unicode.S) }

func writeUser(w http.ResponseWriter, v any) {
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, http.StatusOK, v)
}

// fail answers the errors that several endpoints have in common.
func (h handlers) fail(w http.ResponseWriter, r *http.Request, err error) {
	var locked *auth.LockedError
	switch {
	case errors.As(err, &locked):
		writeLocked(w, locked, "Terlalu banyak percobaan login.")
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
