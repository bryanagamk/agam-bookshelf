package user

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/audit"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

// invitationLifetime is how long a link can be used (PRD D38).
const invitationLifetime = 7 * 24 * time.Hour

const maxLabel = 50 // characters

var errInvitation = errors.New("the invitation is unknown, used, withdrawn or expired")

// usable is the condition for invitations that can still be used; its parameter is
// the current time. Those of a former admin cannot.
const usable = "expires_at > ? AND created_by IN (SELECT id FROM users WHERE role = 'admin')"

// invitation is the Invitation schema of the API.
type invitation struct {
	ID        int64     `json:"id"`
	Label     string    `json:"label"`
	ExpiresAt time.Time `json:"expires_at"`
	CreatedAt time.Time `json:"created_at"`
}

// newInvitation is the InvitationCreated schema. The token is not shown again.
type newInvitation struct {
	invitation
	Token string `json:"token"`
}

// registerInvitations adds the routes below /api/invitations. The two for those
// who were invited need no session: the token, which cannot be guessed, is their
// permission. It is in the body, because URLs end up in logs.
func registerInvitations(r chi.Router, d *app.Deps) {
	// Not the slot of the admins, whom somebody with a link could then keep waiting.
	h := adminHandlers{handlers{d}, make(chan struct{}, 1)}
	r.Post("/invitations/check", h.checkInvitation)
	r.Post("/invitations/accept", h.acceptInvitation)
	r = r.With(auth.RequireRole(auth.RoleAdmin))
	r.Get("/invitations", h.listInvitations)
	r.Post("/invitations", h.createInvitation)
	r.Delete("/invitations/{invitationId}", h.withdrawInvitation)
}

func (h adminHandlers) listInvitations(w http.ResponseWriter, r *http.Request) {
	items, err := invitations(r.Context(), h.DB.Read())
	h.respond(w, r, err, http.StatusOK, map[string][]invitation{"items": items})
}

func invitations(ctx context.Context, q db.Queryer) (items []invitation, err error) {
	rows, err := q.QueryContext(ctx, "SELECT id, label, expires_at, created_at FROM invitations WHERE "+usable+" ORDER BY id DESC", time.Now())
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	items = []invitation{}
	for rows.Next() {
		var i invitation
		if err := rows.Scan(&i.ID, &i.Label, &i.ExpiresAt, &i.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	return items, rows.Err()
}

func (h adminHandlers) createInvitation(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label string `json:"label"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	if problem := textline.Clean(&body.Label, 0, maxLabel); problem != "" {
		httpx.WriteValidationError(w, map[string]string{"label": problem})
		return
	}
	admin, _ := auth.CurrentUser(r.Context())
	now := time.Now().UTC().Truncate(time.Second) // stored in seconds
	created := newInvitation{Token: rand.Text(), invitation: invitation{Label: body.Label, ExpiresAt: now.Add(invitationLifetime), CreatedAt: now}}
	err := h.write(r.Context(), func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(r.Context(), "DELETE FROM invitations WHERE expires_at <= ?", now); err != nil {
			return err
		}
		res, err := tx.ExecContext(r.Context(), "INSERT INTO invitations (token_hash, label, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
			h.Auth.HashInvitation(created.Token), created.Label, admin.ID, created.ExpiresAt, now)
		if err != nil {
			return err
		}
		created.ID, err = res.LastInsertId()
		return err
	})
	if err == nil {
		audit.Log(r.Context(), h.Logger, "create_invitation", "invitation_id", created.ID)
	}
	h.respond(w, r, err, http.StatusCreated, created)
}

func (h adminHandlers) withdrawInvitation(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(chi.URLParam(r, "invitationId"), 10, 64) // no invitation has the id 0
	err := h.write(r.Context(), func(tx *sql.Tx) error {
		res, err := tx.ExecContext(r.Context(), "DELETE FROM invitations WHERE id = ?", id)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n > 0 {
			return err
		}
		return errNotFound
	})
	if err == nil {
		audit.Log(r.Context(), h.Logger, "withdraw_invitation", "invitation_id", id)
	}
	h.respond(w, r, err, http.StatusNoContent, nil)
}

func (h adminHandlers) checkInvitation(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	expires, err := h.findInvitation(r.Context(), body.Token)
	h.respondInvited(w, r, err, http.StatusOK, map[string]time.Time{"expires_at": expires})
}

// findInvitation returns when the invitation expires, or errInvitation.
func (h adminHandlers) findInvitation(ctx context.Context, token string) (expires time.Time, err error) {
	err = h.DB.Read().QueryRowContext(ctx, "SELECT expires_at FROM invitations WHERE token_hash = ? AND "+usable,
		h.Auth.HashInvitation(token), time.Now()).Scan(&expires)
	if errors.Is(err, sql.ErrNoRows) {
		err = errInvitation
	}
	return expires, err
}

// acceptInvitation creates the account and logs in. The invitation is only used up
// if that succeeds.
func (h adminHandlers) acceptInvitation(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token       string  `json:"token"`
		Email       string  `json:"email"`
		Password    string  `json:"password"`
		DisplayName *string `json:"display_name"`
	}
	if !httpx.DecodeJSON(w, r, maxBody, &body) {
		return
	}
	ctx := r.Context()
	// Before the slow hash, which is only for those who were invited.
	if _, err := h.findInvitation(ctx, body.Token); err != nil {
		h.respondInvited(w, r, err, 0, nil)
		return
	}
	invalid := map[string]string{}
	account := newAccount{email: checkAccount(invalid, body.Email, body.Password, &body.DisplayName), role: auth.RoleReader}
	if len(invalid) > 0 {
		httpx.WriteValidationError(w, invalid)
		return
	}
	account.displayName = *body.DisplayName

	var u User
	var cookie *http.Cookie
	var id, invitedBy int64
	hash, err := h.hash(ctx, body.Password)
	if err == nil {
		account.hash = hash
		err = h.DB.Write(ctx, func(tx *sql.Tx) error {
			// The same link may have been used at the same time.
			err := tx.QueryRowContext(ctx, "DELETE FROM invitations WHERE token_hash = ? AND "+usable+" RETURNING id, created_by",
				h.Auth.HashInvitation(body.Token), time.Now()).Scan(&id, &invitedBy)
			if errors.Is(err, sql.ErrNoRows) {
				return errInvitation
			}
			if err != nil {
				return err
			}
			if u, err = insert(ctx, tx, account); err != nil {
				return err
			}
			cookie, err = h.Auth.StartSession(ctx, tx, u.ID)
			return err
		})
	}
	if err == nil {
		ctx = auth.WithUser(ctx, auth.User{ID: u.ID, Role: u.Role})
		audit.Log(ctx, h.Logger, "accept_invitation", "user_id", u.ID, "role", u.Role, "invitation_id", id, "invited_by", invitedBy)
		auth.SetCookie(w, cookie)
	}
	h.respondInvited(w, r, err, http.StatusCreated, map[string]User{"user": u})
}

func (h adminHandlers) respondInvited(w http.ResponseWriter, r *http.Request, err error, status int, v any) {
	if errors.Is(err, errInvitation) {
		httpx.WriteError(w, http.StatusNotFound, "not_found",
			fmt.Sprintf("Undangan ini tidak berlaku lagi. Link hanya bisa dipakai sekali dan dalam %d hari.", int(invitationLifetime.Hours()/24)))
		return
	}
	h.respond(w, r, err, status, v)
}
