package progress

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bryanagamk/agam-bookshelf/internal/achievement"
	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/config"
)

// withAchievements serves the routes of package achievement as well, at the real time.
// Its log is returned.
func (a *api) withAchievements() *bytes.Buffer {
	log := &bytes.Buffer{}
	d := &app.Deps{DB: a.db, Config: &config.Config{AppBaseURL: origin}, Logger: slog.New(slog.NewTextHandler(log, nil))}
	a.now = time.Now()
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(auth.WithUser(r.Context(), a.user)))
		})
	})
	register(r, handlers{d, func() time.Time { return a.now }})
	achievement.Register(r, d)
	a.h = r
	return log
}

func (a *api) send(method, path, body string) string {
	a.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	if a.h.ServeHTTP(rec, r); rec.Code >= 300 {
		a.Fatalf("%s %s %s: %d %s", method, path, body, rec.Code, rec.Body)
	}
	return rec.Body.String()
}

// position is a request to save the position; the seconds decide which is newer.
func (a *api) position(second int, fields string) func() {
	return func() {
		a.Helper()
		a.send("PUT", "/books/1/progress", fmt.Sprintf(`{%s,"client_updated_at":%q}`, fields, a.now.Add(time.Duration(second-60)*time.Second).UTC().Format(time.RFC3339)))
	}
}

// pages is a request to record the pages first to last of book 1 on a day before today.
func (a *api) pages(daysAgo, first, last int) func() {
	return func() {
		a.Helper()
		list, _ := json.Marshal(numbers(first, last))
		a.send("POST", "/reading", fmt.Sprintf(`{"book_id":1,"day":%q,"pages":%s}`, a.day(daysAgo), list))
	}
}

func numbers(first, last int) (list []int) {
	for n := first; n <= last; n++ {
		list = append(list, n)
	}
	return list
}

func (a *api) day(daysAgo int) string {
	return a.now.UTC().AddDate(0, 0, -daysAgo).Format(time.DateOnly)
}

// reached returns the stored rows of what was reached: "first_book day", and
// "finished day days".
func (a *api) reached() string {
	a.Helper()
	var s string
	if err := a.db.Read().QueryRowContext(a.Context(), `SELECT coalesce(group_concat(x, '; '), '') FROM (
		SELECT badge || ' ' || day AS x FROM badges UNION ALL
		SELECT concat_ws(' ', 'finished', finished_day, days) FROM book_reads WHERE finished_day IS NOT NULL)`).Scan(&s); err != nil {
		a.Fatal(err)
	}
	return s
}

const lastPage = `"page":432,"percentage":100`

// The position and the records of the same reading come over different queues of the
// client, so either can be first.
func TestAchievementsInAnyOrder(t *testing.T) {
	for name, order := range map[string][]int{"pages, position": {0, 1, 2}, "position, pages": {2, 0, 1}, "position between": {0, 2, 1}} {
		a := newAPI(t)
		a.withAchievements()
		steps := []func(){a.pages(3, 1, 200), a.pages(0, 201, 432), a.position(1, lastPage)}
		for _, i := range order {
			steps[i]()
		}
		if want := fmt.Sprintf("first_book %s; finished %[1]s 4", a.day(0)); a.reached() != want {
			t.Errorf("%s: %q, want %q", name, a.reached(), want)
		}
		if got := a.send("GET", "/achievements?today="+a.day(0), ""); !strings.Contains(got, `"finished":{"book":{"id":1,`) || !strings.Contains(got, `"days":4`) {
			t.Errorf("%s: %s", name, got)
		}
	}
}

// Neither a jump to the last page nor the choice of the status earns anything.
func TestJumpEarnsNothing(t *testing.T) {
	for name, fields := range map[string]string{"jump": lastPage, "chosen": `"status":"finished"`} {
		a := newAPI(t)
		log := a.withAchievements()
		a.position(1, fields)()
		a.pages(0, 432, 432)()
		a.position(2, fields)()
		a.pages(0, 1, 214)() // 215 of 432 pages
		a.position(3, fields)()
		if got := a.send("GET", "/achievements?today="+a.day(0), ""); a.reached() != "" || !strings.Contains(got, `"id":"first_book","earned_on":null,"current":0`) {
			t.Errorf("%s: %q, %s", name, a.reached(), got)
		}
		a.pages(0, 215, 215)() // half of them
		if want := fmt.Sprintf("first_book %s; finished %[1]s 1", a.day(0)); a.reached() != want {
			t.Errorf("%s: %q, want %q", name, a.reached(), want)
		}
		if log.Len() > 0 {
			t.Error(log)
		}
	}
}

// The position is stored whatever happens to the achievements.
func TestSavedDespiteAchievements(t *testing.T) {
	for name, damage := range map[string]string{
		"damaged row":         "UPDATE reading_days SET pages = '9-1'",
		"no table":            "DROP TABLE badges",
		"after half the work": "CREATE TRIGGER stop BEFORE INSERT ON badges BEGIN SELECT raise(ABORT, 'no'); END",
	} {
		a := newAPI(t)
		log := a.withAchievements()
		a.pages(0, 1, 432)()
		a.write(func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, damage)
			return err
		})
		a.position(1, lastPage)()
		if got := a.do("GET", "1", "").Body.String(); !strings.Contains(got, `"status":"finished"`) {
			t.Errorf("%s: %s", name, got)
		}
		if !strings.Contains(log.String(), "achievements were not evaluated") {
			t.Errorf("%s: log %q", name, log)
		}
		var marked int
		if err := a.db.Read().QueryRowContext(t.Context(), "SELECT count(*) FROM book_reads").Scan(&marked); err != nil || marked != 0 {
			t.Errorf("%s: a part is stored: %d, %v", name, marked, err)
		}
	}
}
