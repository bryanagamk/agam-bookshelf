package user_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// auditLines returns the audit lines logged so far, without time and request id,
// and empties the log.
func (a *api) auditLines() (lines []map[string]any) {
	a.t.Helper()
	for dec := json.NewDecoder(&a.log); dec.More(); {
		var line map[string]any
		if err := dec.Decode(&line); err != nil {
			a.t.Fatal(err)
		}
		if line["msg"] != "audit" {
			continue
		}
		if line["level"] != "INFO" || line["request_id"] == nil {
			a.t.Errorf("audit line %v", line)
		}
		for _, key := range []string{"time", "level", "msg", "request_id"} {
			delete(line, key)
		}
		lines = append(lines, line)
	}
	a.log.Reset()
	return lines
}

func TestAudit(t *testing.T) {
	a := newAPI(t)
	admin, reader := a.admin(), a.login("siti@example.com", password)
	a.log.Reset()
	const none = ""
	var raw strings.Builder
	for _, tt := range []struct {
		method, path, body string
		cookie             *http.Cookie
		status             int
		want               string
	}{
		{"POST", "/users", `{"email":"dewi@example.com","password":"sementara-789","display_name":"Dewi Lestari"}`, admin, 201,
			`{"action":"create_user","actor_id":1,"user_id":3,"role":"reader"}`},
		{"POST", "/users", `{"email":"dewi@example.com","password":"sementara-789"}`, admin, 409, none},
		{"POST", "/users", `{"email":"dewi","password":"sementara-789"}`, admin, 422, none},
		{"POST", "/users", `{"email":"x@example.com","password":"sementara-789"}`, reader, 403, none},

		{"PATCH", "/users/3", `{"display_name":"Dewi Rahasia"}`, admin, 200, `{"action":"update_user","actor_id":1,"user_id":3,"fields":["display_name"]}`},
		{"PATCH", "/users/3", `{"display_name":"Dewi Rahasia","role":"admin"}`, admin, 200, `{"action":"update_user","actor_id":1,"user_id":3,"fields":["role"],"role":"admin"}`},
		{"PATCH", "/users/3", `{"display_name":"Dewi Lestari","role":"reader"}`, admin, 200,
			`{"action":"update_user","actor_id":1,"user_id":3,"fields":["display_name","role"],"role":"reader"}`},
		{"PATCH", "/users/3", `{"display_name":"Dewi Lestari","role":"reader"}`, admin, 200, none}, // as it was
		{"PATCH", "/users/1", `{"role":"reader"}`, admin, 409, none},
		{"PATCH", "/users/99", `{"role":"reader"}`, admin, 404, none},
		{"PATCH", "/auth/me", `{"display_name":"Siti Rahasia"}`, reader, 200, `{"action":"update_user","actor_id":2,"user_id":2,"fields":["display_name"]}`},
		{"PATCH", "/auth/me", `{"display_name":" Siti Rahasia "}`, reader, 200, none},

		{"POST", "/users/3/reset-password", `{"new_password":"reset-dewi-2026"}`, admin, 204, `{"action":"reset_password","actor_id":1,"user_id":3}`},
		{"POST", "/users/3/reset-password", `{"new_password":"kurang"}`, admin, 422, none},
		{"POST", "/users/99/reset-password", `{"new_password":"reset-dewi-2026"}`, admin, 404, none},
		{"PATCH", "/auth/me/password", `{"current_password":"salah-123","new_password":"lebih-rahasia-456"}`, reader, 422, none},
		{"PATCH", "/auth/me/password", fmt.Sprintf(`{"current_password":%q,"new_password":"lebih-rahasia-456"}`, password), reader, 204,
			`{"action":"change_password","actor_id":2,"user_id":2}`},

		{"DELETE", "/users/1", "", admin, 409, none},
		{"DELETE", "/users/99", "", admin, 404, none},
		{"DELETE", "/users/3", "", admin, 204, `{"action":"delete_user","actor_id":1,"user_id":3}`},
	} {
		rec := a.request(tt.method, "/api"+tt.path, tt.body, tt.cookie)
		if rec.Code != tt.status {
			t.Fatalf("%s %s %s: %d %s, want %d", tt.method, tt.path, tt.body, rec.Code, rec.Body, tt.status)
		}
		raw.WriteString(a.log.String())
		var want []map[string]any
		if tt.want != none {
			want = []map[string]any{{}}
			if err := json.Unmarshal([]byte(tt.want), &want[0]); err != nil {
				t.Fatal(err)
			}
		}
		if got := a.auditLines(); !reflect.DeepEqual(got, want) {
			t.Errorf("%s %s %s: logged %v, want %v", tt.method, tt.path, tt.body, got, want)
		}
	}
	for _, private := range []string{"@", "Dewi", "Siti", "Rahasia", "sementara", "reset-dewi", "lebih-rahasia", "salah-123", password, "argon2", admin.Value, reader.Value} {
		if strings.Contains(raw.String(), private) {
			t.Errorf("%q is in the log", private)
		}
	}
}
