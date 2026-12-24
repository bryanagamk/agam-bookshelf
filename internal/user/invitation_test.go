package user_test

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/db/dbtest"
)

const badInvitation = `{"error":{"code":"not_found","message":"Undangan ini tidak berlaku lagi. Link hanya bisa dipakai sekali dan dalam 7 hari."}}`

type invitation struct {
	ID        int64
	Label     string
	Token     string
	ExpiresAt time.Time `json:"expires_at"`
}

func (a *api) invite(admin *http.Cookie, label string) invitation {
	a.t.Helper()
	return decode[invitation](a.t, a.request("POST", "/api/invitations", fmt.Sprintf(`{"label":%q}`, label), admin), 201)
}

func (a *api) check(token string) int {
	return a.request("POST", "/api/invitations/check", fmt.Sprintf(`{"token":%q}`, token), nil).Code
}

func acceptBody(token, email string) string {
	return fmt.Sprintf(`{"token":%q,"email":%q,"password":"pilihan-dewi-1","display_name":" Dewi "}`, token, email)
}

func TestInvitation(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	i := a.invite(admin, " Dewi, klub buku ")
	if left := time.Until(i.ExpiresAt); i.Label != "Dewi, klub buku" || len(i.Token) < 26 || left < 7*24*time.Hour-time.Minute || left > 7*24*time.Hour {
		t.Errorf("got %+v", i)
	}
	if a.count("SELECT count(*) FROM invitations WHERE token_hash LIKE '%"+i.Token+"%'") != 0 {
		t.Error("the token is stored")
	}
	list := a.request("GET", "/api/invitations", "", admin)
	if list.Code != 200 || !strings.Contains(list.Body.String(), "Dewi, klub buku") || strings.Contains(list.Body.String(), i.Token) {
		t.Errorf("list: %s", list.Body)
	}

	// Mistakes do not use it up.
	const accept = "/api/invitations/accept"
	wantJSON(t, a.request("POST", accept, acceptBody(i.Token, "SITI@example.com"), nil), 409, duplicate)
	rec := a.request("POST", accept, fmt.Sprintf(`{"token":%q,"email":"dewi","password":"kurang","display_name":""}`, i.Token), nil)
	for _, field := range []string{"email", "password", "display_name"} {
		if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"`+field+`"`) {
			t.Errorf("%s: %d %s", field, rec.Code, rec.Body)
		}
	}
	if status := a.request("POST", accept, strings.Replace(acceptBody(i.Token, "x@example.com"), "{", `{"role":"admin",`, 1), nil).Code; status != 422 {
		t.Errorf("choosing a role: %d", status)
	}
	if a.check(i.Token) != 200 {
		t.Fatal("the invitation is used up")
	}

	a.log.Reset()
	rec = a.request("POST", accept, acceptBody(i.Token, "Dewi@Example.com"), nil)
	created := decode[struct {
		User struct {
			ID                      int64
			Email, Role             string
			DisplayName             string `json:"display_name"`
			PasswordChangeSuggested bool   `json:"password_change_suggested"`
		}
	}](t, rec, 201).User
	if created.Email != "dewi@example.com" || created.Role != "reader" || created.DisplayName != "Dewi" || created.PasswordChangeSuggested {
		t.Errorf("created %+v", created)
	}
	log := a.log.String()
	if lines := a.auditLines(); len(lines) != 1 || lines[0]["action"] != "accept_invitation" || lines[0]["invited_by"] != 1.0 ||
		lines[0]["actor_id"] != float64(created.ID) || lines[0]["user_id"] != float64(created.ID) {
		t.Errorf("logged %v", lines)
	}
	if strings.Contains(log, i.Token) || strings.Contains(strings.ToLower(log), "dewi") {
		t.Errorf("private data in the log: %s", log)
	}
	// Logged in at once, and later with the password.
	if me := a.do("GET", "me", "", rec.Result().Cookies()[0]); !strings.Contains(me.Body.String(), "dewi@example.com") {
		t.Errorf("me: %s", me.Body)
	}
	a.login("dewi@example.com", "pilihan-dewi-1")

	wantJSON(t, a.request("POST", accept, acceptBody(i.Token, "lain@example.com"), nil), 404, badInvitation)
	wantJSON(t, a.request("GET", "/api/invitations", "", admin), 200, `{"items":[]}`)
}

func TestUnusableInvitations(t *testing.T) {
	a := newAPI(t)
	admin := a.admin()
	users := a.count("SELECT count(*) FROM users")
	refused := func(name, token string) {
		t.Helper()
		wantJSON(t, a.request("POST", "/api/invitations/check", fmt.Sprintf(`{"token":%q}`, token), nil), 404, badInvitation)
		wantJSON(t, a.request("POST", "/api/invitations/accept", acceptBody(token, "dewi@example.com"), nil), 404, badInvitation)
		if a.count("SELECT count(*) FROM users") != users {
			t.Errorf("%s: a user was created", name)
		}
	}
	refused("unknown", "AAAAAAAAAAAAAAAAAAAAAAAAAA")
	refused("empty", "")

	i := a.invite(admin, "")
	path := fmt.Sprintf("/api/invitations/%d", i.ID)
	wantStatus(t, a.request("DELETE", path, "", admin), 204)
	wantJSON(t, a.request("DELETE", path, "", admin), 404, notFound)
	wantJSON(t, a.request("DELETE", "/api/invitations/x", "", admin), 404, notFound)
	refused("withdrawn", i.Token)

	i = a.invite(admin, "")
	a.exec("UPDATE invitations SET expires_at = '2026-01-01 00:00:00'")
	refused("expired", i.Token)
	wantJSON(t, a.request("GET", "/api/invitations", "", admin), 200, `{"items":[]}`)
	a.invite(admin, "") // removes old ones
	if n := a.count("SELECT count(*) FROM invitations"); n != 1 {
		t.Errorf("%d invitations, want 1", n)
	}

	a.exec("UPDATE users SET role = 'admin' WHERE id = 2")
	i = a.invite(a.login("siti@example.com", password), "")
	if a.check(i.Token) != 200 {
		t.Error("the second admin cannot invite")
	}
	a.exec("UPDATE users SET role = 'reader' WHERE id = 2")
	refused("of a former admin", i.Token)
	a.exec("UPDATE users SET role = 'admin' WHERE id = 2")
	wantStatus(t, a.request("DELETE", "/api/users/2", "", admin), 204)
	users--
	refused("of a deleted admin", i.Token)

	rec := a.request("POST", "/api/invitations", fmt.Sprintf(`{"label":%q}`, strings.Repeat("é", 51)), admin)
	if rec.Code != 422 || !strings.Contains(rec.Body.String(), "label") {
		t.Errorf("long label: %d %s", rec.Code, rec.Body)
	}
}

func TestInvitationsAreForAdmins(t *testing.T) {
	a := newAPI(t)
	i, reader := a.invite(a.admin(), ""), a.login("siti@example.com", password)
	for _, e := range [][3]string{
		{"GET", "", ""}, {"POST", "", "{}"}, {"DELETE", fmt.Sprintf("/%d", i.ID), ""},
	} {
		wantJSON(t, a.request(e[0], "/api/invitations"+e[1], e[2], nil), 401, loggedOut)
		wantJSON(t, a.request(e[0], "/api/invitations"+e[1], e[2], reader), 403, forbidden)
	}
	if a.count("SELECT count(*) FROM invitations") != 1 {
		t.Error("a refused request had an effect")
	}
}

// One link makes one account, also when it is used several times at once.
func TestInvitationIsUsedOnce(t *testing.T) {
	a := newAPIWith(t, dbtest.NewFile(t))
	i := a.invite(a.admin(), "")
	var wg sync.WaitGroup
	statuses := make([]int, 6)
	for n := range statuses {
		wg.Go(func() {
			statuses[n] = a.request("POST", "/api/invitations/accept", acceptBody(i.Token, fmt.Sprintf("dewi%d@example.com", n)), nil).Code
		})
	}
	wg.Wait()
	created := 0
	for _, s := range statuses {
		if s == 201 {
			created++
		} else if s != 404 {
			t.Errorf("status %d", s)
		}
	}
	if created != 1 || a.count("SELECT count(*) FROM users") != 3 {
		t.Errorf("statuses %v", statuses)
	}
}
