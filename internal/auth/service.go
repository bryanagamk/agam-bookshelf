package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/config"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
)

const (
	cookieName = "ab_session"
	// sessionTTL is how long a session lives after its last use (PRD D23).
	sessionTTL = 7 * 24 * time.Hour
	// renewInterval is how often at most a session in use is extended.
	renewInterval = time.Hour
	// renewTimeout keeps a request from waiting long for other writers only to
	// extend its session.
	renewTimeout    = 2 * time.Second
	cleanupInterval = time.Hour
	// busyLogInterval is how often at most a full queue is logged: a flood of
	// logins must not become a flood of warnings.
	busyLogInterval = time.Minute
)

var (
	// ErrInvalidCredentials means a wrong email or password. It does not say which.
	ErrInvalidCredentials = errors.New("invalid credentials")
	// ErrNoUser means that the context has no user, or one that does not exist.
	ErrNoUser = errors.New("no such user")
)

// Service checks passwords and manages sessions.
type Service struct {
	db      *db.DB
	secret  []byte
	log     *slog.Logger
	now     func() time.Time
	hasher  *hasher
	logins  *limiter[netip.Prefix] // by clientKey
	changes *limiter[int64]        // password changes, by user id

	busyLogged atomic.Int64 // Unix time of the last warning about a full queue

	basicMu sync.Mutex
	basic   map[int64]basicEntry // by user id
}

// New returns a Service. Changing secret logs everybody out.
func New(database *db.DB, secret config.Secret, log *slog.Logger) *Service {
	s := &Service{
		db: database, secret: []byte(secret.Reveal()), log: log, now: time.Now,
		hasher: newHasher(), basic: map[int64]basicEntry{},
	}
	clock := func() time.Time { return s.now() }
	s.logins, s.changes = newLimiter[netip.Prefix](clock), newLimiter[int64](clock)
	return s
}

// HashPassword returns the argon2id hash to store in users.password_hash. It is
// slow and may have to wait: do not call it inside db.Write. The error is a
// *BusyError if too many others wait already.
func (s *Service) HashPassword(ctx context.Context, password string) (string, error) {
	hash, err := s.hasher.hash(ctx, password)
	s.warnBusy(ctx, err)
	return hash, err
}

func (s *Service) verify(ctx context.Context, hash, password string) (bool, error) {
	ok, err := s.hasher.verify(ctx, hash, password)
	s.warnBusy(ctx, err)
	return ok, err
}

// warnBusy logs now and then that the queue for hashing is full.
func (s *Service) warnBusy(ctx context.Context, err error) {
	var busy *BusyError
	if !errors.As(err, &busy) {
		return
	}
	last, now := s.busyLogged.Load(), s.now().Unix()
	if now-last >= int64(busyLogInterval/time.Second) && s.busyLogged.CompareAndSwap(last, now) {
		s.log.WarnContext(ctx, "too many password checks at once, refusing more", "limit", maxQueuedHashes)
	}
}

// NormalizeEmail returns the form in which the emails of new accounts are stored:
// lower-case, with accents in one form (NFC), because devices type them
// differently.
func NormalizeEmail(email string) string {
	return norm.NFC.String(strings.ToLower(norm.NFC.String(email)))
}

// account is what a login needs to know about a user.
type account struct {
	User
	hash string
}

// CheckLock returns a *LockedError while logins from ip are locked.
func (s *Service) CheckLock(ip netip.Addr) error { return s.logins.locked(clientKey(ip)) }

// check verifies an email and password under the login lock of ip. trusted may
// accept a known account without the slow password check; it may be nil.
func (s *Service) check(ctx context.Context, ip netip.Addr, email, password string, trusted func(account) bool) (account, error) {
	done, err := s.logins.begin(ctx, clientKey(ip))
	if err != nil {
		return account{}, err
	}
	failed := false
	defer func() {
		if done(failed) {
			s.log.WarnContext(ctx, "login locked after repeated failures", "ip", ip.String())
		}
	}()

	var a account
	// Older accounts were stored as typed, without NFC. If there is one for the
	// email exactly as it is typed now, that is the one.
	normal := NormalizeEmail(email)
	err = s.db.Read().QueryRowContext(ctx, `SELECT id, role, password_hash FROM users WHERE email IN (?1, ?2, ?3)
		ORDER BY email = ?1 DESC, email = ?2 DESC LIMIT 1`, strings.ToLower(email), normal, norm.NFD.String(normal)).
		Scan(&a.ID, &a.Role, &a.hash)
	known := err == nil
	switch {
	case errors.Is(err, sql.ErrNoRows):
		a.hash = dummyHash // take the same time as for a known email
	case err != nil:
		return account{}, err
	case trusted != nil && trusted(a):
		return a, nil
	}
	ok, err := s.verify(ctx, a.hash, password)
	if err != nil {
		return account{}, err
	}
	if !ok || !known {
		failed = true
		return account{}, ErrInvalidCredentials
	}
	return a, nil
}

// Login checks the password and starts a session. Send the returned cookie with
// SetCookie. The error is ErrInvalidCredentials, a *LockedError, a *BusyError or
// unexpected.
func (s *Service) Login(ctx context.Context, ip netip.Addr, email, password string) (User, *http.Cookie, error) {
	a, err := s.check(ctx, ip, email, password, nil)
	if err != nil {
		return User{}, nil, err
	}
	token := rand.Text()
	now := s.now()
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		// The password may have changed since the check, which revoked all
		// sessions: do not add one with the old password.
		res, err := tx.ExecContext(ctx, `INSERT INTO sessions (id, user_id, expires_at, created_at)
			SELECT ?, id, ?, ? FROM users WHERE id = ? AND password_hash = ?`,
			s.sessionID(token), now.Add(sessionTTL), now, a.ID, a.hash)
		return requireRow(res, err, ErrInvalidCredentials)
	})
	if err != nil {
		return User{}, nil, err
	}
	return a.User, sessionCookie(token), nil
}

// StartSession starts a session of a user that was created in the same
// transaction. Send the cookie with SetCookie after the commit.
func (s *Service) StartSession(ctx context.Context, tx *sql.Tx, userID int64) (*http.Cookie, error) {
	token, now := rand.Text(), s.now()
	_, err := tx.ExecContext(ctx, "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
		s.sessionID(token), userID, now.Add(sessionTTL), now)
	return sessionCookie(token), err
}

// requireRow returns missing if a statement changed no row.
func requireRow(res sql.Result, err, missing error) error {
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n > 0 {
		return err
	}
	return missing
}

// Logout ends the session of r, if there is one, and returns the cookie that
// removes the session cookie.
func (s *Service) Logout(r *http.Request) (*http.Cookie, error) {
	if c, err := r.Cookie(cookieName); err == nil {
		err := s.db.Write(r.Context(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(r.Context(), "DELETE FROM sessions WHERE id = ?", s.sessionID(c.Value))
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	return cookie("", -1), nil // sent as Max-Age=0
}

// ChangePassword sets a new password for the current user, ends all other
// sessions of that user and withdraws the advice to change the password.
// ErrInvalidCredentials means that current is wrong. Repeated wrong passwords
// lock this operation for the user, in all sessions, but neither the session nor
// logins: the error is then a *LockedError. A *BusyError changes nothing.
func (s *Service) ChangePassword(ctx context.Context, current, next string) error {
	u, ok := CurrentUser(ctx)
	if !ok {
		return ErrNoUser
	}
	// One change per user at a time: many requests of one user must not fill the
	// queue for hashing, where all logins wait.
	done, err := s.changes.begin(ctx, u.ID)
	if err != nil {
		return err
	}
	failed := false
	defer func() {
		if done(failed) {
			s.log.WarnContext(ctx, "password change locked after repeated failures", "user_id", u.ID)
		}
	}()
	var oldHash string
	err = s.db.Read().QueryRowContext(ctx, "SELECT password_hash FROM users WHERE id = ?", u.ID).Scan(&oldHash)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNoUser
	}
	if err != nil {
		return err
	}
	if ok, err := s.verify(ctx, oldHash, current); err != nil {
		return err
	} else if !ok {
		failed = true
		return ErrInvalidCredentials
	}
	newHash, err := s.HashPassword(ctx, next)
	if err != nil {
		return err
	}
	session, _ := ctx.Value(sessionKey{}).(string)
	err = s.db.Write(ctx, func(tx *sql.Tx) error {
		// The condition on the hash detects a change or reset in the meantime.
		res, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, password_change_suggested = 0
			WHERE id = ? AND password_hash = ?`, newHash, u.ID, oldHash)
		if err := requireRow(res, err, ErrInvalidCredentials); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM sessions WHERE user_id = ? AND id <> ?", u.ID, session)
		return err
	})
	if err == nil {
		// Unlike for logins this gives no extra guesses: it takes the password.
		s.changes.reset(u.ID)
	}
	return err
}

type sessionKey struct{}

// sessionID is the database key of a session: a stolen database holds no usable
// tokens.
func (s *Service) sessionID(token string) string { return hex.EncodeToString(s.mac(token)) }

// HashInvitation returns the form in which the token of an invitation is stored.
func (s *Service) HashInvitation(token string) string {
	return hex.EncodeToString(s.mac("invitation:" + token))
}

func (s *Service) mac(message string) []byte {
	m := hmac.New(sha256.New, s.secret)
	_, _ = m.Write([]byte(message)) // never fails
	return m.Sum(nil)
}

func sessionCookie(token string) *http.Cookie { return cookie(token, int(sessionTTL/time.Second)) }

func cookie(value string, maxAge int) *http.Cookie {
	c := &http.Cookie{
		Name: cookieName, Value: value, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode,
	}
	relaxCookie(c) // dev builds only
	return c
}

// SetCookie sends c. It replaces a renewed session cookie that the middleware
// has already put into the response.
func SetCookie(w http.ResponseWriter, c *http.Cookie) { w.Header().Set("Set-Cookie", c.String()) }

// Authenticate is the middleware that puts the user of a valid session cookie
// into the context. Other requests continue without a user. A session in use is
// extended, together with its cookie, at most once per renewInterval.
func (s *Service) Authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(cookieName)
		if err != nil {
			next.ServeHTTP(w, r)
			return
		}
		ctx, id, now := r.Context(), s.sessionID(c.Value), s.now().Truncate(time.Second) // stored in seconds
		var u User
		var expires time.Time
		err = s.db.Read().QueryRowContext(ctx, `SELECT u.id, u.role, s.expires_at
			FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?`, id, now).
			Scan(&u.ID, &u.Role, &expires)
		if errors.Is(err, sql.ErrNoRows) {
			next.ServeHTTP(w, r)
			return
		}
		if err != nil {
			httpx.WriteInternalError(w, r, s.log, err)
			return
		}
		if renewed := now.Add(sessionTTL); renewed.Sub(expires) >= renewInterval {
			switch extended, err := s.extend(ctx, id, expires, renewed); {
			case err != nil && ctx.Err() != nil: // the client has gone
			case err != nil:
				// The session is still valid; the next request tries again.
				s.log.WarnContext(ctx, "cannot extend session", "err", err)
			case extended:
				SetCookie(w, sessionCookie(c.Value))
			}
		}
		ctx = context.WithValue(WithUser(ctx, u), sessionKey{}, id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// extend reports false if a parallel request was faster or the session is gone.
func (s *Service) extend(ctx context.Context, id string, from, to time.Time) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, renewTimeout)
	defer cancel()
	unchanged := errors.New("unchanged")
	err := s.db.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, "UPDATE sessions SET expires_at = ? WHERE id = ? AND expires_at = ?", to, id, from)
		return requireRow(res, err, unchanged)
	})
	if errors.Is(err, unchanged) {
		return false, nil
	}
	return err == nil, err
}

// StartCleanup deletes expired sessions now and then regularly. stop ends that
// and waits for it; call it before closing the database.
func (s *Service) StartCleanup(ctx context.Context) (stop func()) {
	ctx, cancel := context.WithCancel(ctx)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		ticker := time.NewTicker(cleanupInterval)
		defer ticker.Stop()
		for {
			// stop waits for this short query instead of interrupting it: the
			// database could then not always remove its WAL file when it closes.
			if err := s.deleteExpired(context.WithoutCancel(ctx)); err != nil {
				s.log.ErrorContext(ctx, "cannot delete expired sessions", "err", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return func() {
		cancel()
		<-finished
	}
}

func (s *Service) deleteExpired(ctx context.Context) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE expires_at <= ?", s.now())
		return err
	})
}
