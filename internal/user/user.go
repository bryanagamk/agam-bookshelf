// Package user serves the login and profile endpoints (/api/auth/...) and the
// management of users by admins (/api/users/...), who can also invite them
// (/api/invitations/...). Passwords and sessions are handled by internal/auth.
package user

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

// Limits of api/components/schemas/users.yaml, in characters.
const (
	maxEmail       = 254
	minPassword    = 8
	maxPassword    = 128
	maxDisplayName = 50
)

// User is the User schema of the API.
type User struct {
	ID                      int64     `json:"id"`
	Email                   string    `json:"email"`
	DisplayName             string    `json:"display_name"`
	Role                    auth.Role `json:"role"`
	PasswordChangeSuggested bool      `json:"password_change_suggested"`
	CreatedAt               time.Time `json:"created_at"`
}

// selectUser selects the columns that scan reads.
const selectUser = "SELECT id, email, display_name, role, password_change_suggested, created_at FROM users"

func scan(row interface{ Scan(dest ...any) error }) (u User, err error) {
	err = row.Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.PasswordChangeSuggested, &u.CreatedAt)
	return u, err
}

// get returns sql.ErrNoRows if there is no such user.
func get(ctx context.Context, q db.Queryer, id int64) (User, error) {
	return scan(q.QueryRowContext(ctx, selectUser+" WHERE id = ?", id))
}

func isEmail(email string) bool {
	a, err := mail.ParseAddress(email)
	return err == nil && a.Address == email && utf8.RuneCountInString(email) <= maxEmail
}

// validEmail reports whether email may be used for a new account. Characters that
// nobody can see or type, such as a zero-width space, are refused: two emails
// that look the same would be two accounts.
func validEmail(email string) bool {
	return isEmail(email) && !strings.ContainsFunc(email, func(r rune) bool {
		return unicode.In(r, unicode.Z, unicode.Cc, unicode.Cf, unicode.Variation_Selector) || textline.Blank(r) ||
			r == '\u17b4' || r == '\u17b5' // Khmer vowels that are not shown
	})
}

// defaultDisplayName is the local part of the email, cut to the maximum length.
func defaultDisplayName(email string) string {
	name := []rune(email[:max(strings.LastIndexByte(email, '@'), 0)])
	return string(name[:min(len(name), maxDisplayName)])
}

// Bootstrap creates the first admin from ADMIN_EMAIL and ADMIN_PASSWORD if there
// are no users. Later changes of these variables have no effect.
func Bootstrap(ctx context.Context, d *db.DB, a *auth.Service, cfg *config.Config, log *slog.Logger) error {
	var exists bool
	if err := d.Read().QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM users)").Scan(&exists); err != nil || exists {
		return err
	}
	email := auth.NormalizeEmail(cfg.AdminEmail)
	if !validEmail(email) {
		return errors.New("ADMIN_EMAIL is not usable: it must be an email address without spaces or invisible characters")
	}
	hash, err := a.HashPassword(ctx, cfg.AdminPassword.Reveal())
	if err != nil {
		return fmt.Errorf("hash password: %w", err)
	}
	var created int64
	err = d.Write(ctx, func(tx *sql.Tx) error {
		// Checked again: another process may have been faster.
		res, err := tx.ExecContext(ctx, `INSERT INTO users (email, display_name, password_hash, role, password_change_suggested)
			SELECT ?, ?, ?, ?, 0 WHERE NOT EXISTS (SELECT 1 FROM users)`, email, defaultDisplayName(email), hash, auth.RoleAdmin)
		if err != nil {
			return err
		}
		created, err = res.RowsAffected()
		return err
	})
	if err == nil && created > 0 {
		log.InfoContext(ctx, "created the first admin from ADMIN_EMAIL")
	}
	return err
}
