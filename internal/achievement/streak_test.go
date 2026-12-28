package achievement

import (
	"encoding/json"
	"math/rand/v2"
	"os"
	"slices"
	"testing"
)

func number(t *testing.T, day string) int {
	t.Helper()
	n, err := dayNumber(day)
	if err != nil || dayString(n) != day {
		t.Fatalf("%s: %d, %v", day, n, err)
	}
	return n
}

// The same file is for the web app, which goes on with the streak while it is offline.
func TestSharedStreaks(t *testing.T) {
	file, err := os.ReadFile("../../testdata/streaks.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		Cases []struct {
			Name, Today, From, Days string
			Streak                  int
			Longest                 int `json:"longest_streak"`
			Week                    [7]string
		}
	}
	if err := json.Unmarshal(file, &shared); err != nil || len(shared.Cases) < 20 {
		t.Fatal(err, len(shared.Cases))
	}
	for _, c := range shared.Cases {
		var days []int
		for i, day := range c.Days {
			if day == 'x' {
				days = append(days, number(t, c.From)+i)
			}
		}
		today := number(t, c.Today)
		s := computeStreaks(days, today)
		if s.current != c.Streak || len(s.reached) != c.Longest || s.week(days, today) != c.Week {
			t.Errorf("%s: %d, longest %d, week %v, want %+v", c.Name, s.current, len(s.reached), s.week(days, today), c)
		}
	}
}

// slowSpan is the rule word by word: the most days with reading in any span that ends
// on the day end, starts with reading and misses at most one day per week.
func slowSpan(read map[int]bool, first, end, today int) (most, start int) {
	for from := first; from <= end; from++ {
		if !read[from] {
			continue
		}
		days, missed, ok := 0, map[int]int{}, true
		for day := from; day <= end; day++ {
			switch {
			case read[day]:
				days++
			case day == end && day == today: // not over
			default:
				missed[monday(day)]++
				ok = ok && missed[monday(day)] < 2
			}
		}
		if ok && days > most {
			most, start = days, from
		}
	}
	return most, start
}

func slowStreaks(days []int, today int) (s streaks) {
	if len(days) == 0 {
		return s
	}
	read := map[int]bool{}
	for _, day := range days {
		read[day] = true
	}
	first, last := days[0], days[len(days)-1]
	for end := first; end <= last; end++ {
		if !read[end] {
			continue
		}
		most, _ := slowSpan(read, first, end, noDay)
		for len(s.reached) < most {
			s.reached = append(s.reached, end)
		}
	}
	for end := today; end <= max(today, last); end++ {
		if end == today || read[end] {
			if most, start := slowSpan(read, first, end, today); most > s.current {
				s.current, s.start = most, start
			}
		}
	}
	return s
}

const noDay = -1 << 31

func randomDays(r *rand.Rand, today int) []int {
	var days []int
	often := r.Float64()
	for day := today - r.IntN(40); day <= today+2; day++ {
		if r.Float64() < often && (day <= today || r.IntN(4) == 0) {
			days = append(days, day)
		}
	}
	return days
}

func TestRandomStreaks(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	for range 20_000 {
		today := 20_800 + r.IntN(7)
		days := randomDays(r, today)
		got, want := computeStreaks(days, today), slowStreaks(days, today)
		if got.current != want.current || got.start != want.start || !slices.Equal(got.reached, want.reached) {
			t.Fatalf("%v, today %d: %+v, want %+v", days, today, got, want)
		}
		if got.current > len(got.reached) {
			t.Fatalf("%v, today %d: longer than the longest: %+v", days, today, got)
		}
		week := got.week(days, today)
		for i, value := range week {
			day := monday(today) + i
			want := dayNone
			if slices.Contains(days, day) {
				want = dayRead
			} else if got.current > 0 && got.start < day && day < today {
				want = dayRest
			}
			if value != want {
				t.Fatalf("%v, today %d: %v", days, today, week)
			}
		}
	}
}

// One more day of reading, wherever it is, makes no number smaller and no day of a
// badge later. And the longest streak does not shrink while time passes.
func TestStreaksNeverShrink(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	for range 5_000 {
		today := 20_800 + r.IntN(7)
		days := randomDays(r, today)
		before := computeStreaks(days, today)
		for late := today - 42; late <= today+2; late++ {
			i, found := slices.BinarySearch(days, late)
			if found {
				continue
			}
			more := slices.Insert(slices.Clone(days), i, late)
			after := computeStreaks(more, today)
			ok := after.current >= before.current && len(after.reached) >= len(before.reached)
			for n, day := range before.reached {
				ok = ok && after.reached[n] <= day
			}
			if !ok {
				t.Fatalf("%v and then %d, today %d: %+v, before %+v", days, late, today, after, before)
			}
		}
		if later := computeStreaks(days, today+r.IntN(20)); !slices.Equal(later.reached, before.reached) {
			t.Fatalf("%v: %v, later %v", days, before.reached, later.reached)
		}
	}
}

func BenchmarkStreaks(b *testing.B) {
	days := make([]int, 3650)
	for i := range days {
		days[i] = 17_000 + i
	}
	for b.Loop() {
		computeStreaks(days, days[len(days)-1])
	}
}
