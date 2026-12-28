package achievement

import (
	"math"
	"time"
)

// Days are counted from 1970-01-01, which was a Thursday.

func dayNumber(day string) (int, error) {
	t, err := time.Parse(time.DateOnly, day)
	return int(t.Unix() / 86400), err
}

func dayString(day int) string { return time.Unix(int64(day)*86400, 0).UTC().Format(time.DateOnly) }

// monday returns the first day of the week of day.
func monday(day int) int { return day - (day+3)%7 }

// span is the longest span of days that ends on a certain day and in which at most
// one day of each week, from Monday to Sunday, was missed.
type span struct {
	read, start int // number of days with reading, and the first of them
	// The same for the part after the last missed day: what is left if another day of
	// that week is missed.
	readAfter, startAfter int
	missed                int
}

func (s *span) addRead(day int) {
	if s.read == 0 {
		s.start = day
	}
	if s.readAfter == 0 {
		s.startAfter = day
	}
	s.read++
	s.readAfter++
}

// addMissed adds the days after from and before to.
func (s *span) addMissed(from, to int) {
	for day := from + 1; day < to && s.read > 0; day++ {
		if monday(day) == monday(s.missed) {
			s.read, s.start = s.readAfter, s.startAfter
		}
		s.readAfter, s.missed = 0, day
	}
}

// streaks is what follows from the days on which a user has read.
type streaks struct {
	current int
	start   int // first day of the current one, if it is not 0
	// reached[n-1] is the day on which a streak was n days long for the first time, so
	// the longest one has len(reached) days.
	reached []int
}

// computeStreaks takes the days in ascending order. The rule is in §5.4 of the design:
// days without reading do not count, and today is not missed before it is over. A
// day after today was recorded further east; the streak then goes on to there if
// that makes it longer. So one more day of reading never makes a number smaller.
func computeStreaks(days []int, today int) streaks {
	var result streaks
	s := span{missed: math.MinInt32}
	last := today // the last day before the one in the loop; the first has none
	better := func(s span) {
		if s.read > result.current {
			result.current, result.start = s.read, s.start
		}
	}
	atToday := func() {
		s := s
		s.addMissed(last, today)
		better(s)
	}
	for i, day := range days {
		if day > today && (i == 0 || last <= today) {
			atToday()
		}
		s.addMissed(last, day)
		s.addRead(day)
		last = day
		if s.read > len(result.reached) {
			result.reached = append(result.reached, day)
		}
		if day > today {
			better(s)
		}
	}
	if last <= today {
		atToday()
	}
	return result
}

// The values of a day in the week of today.
const (
	dayRead = "read"
	dayRest = "rest" // missed, but the current streak goes on
	dayNone = "none"
)

// week returns the days of the week of today, from Monday.
func (s streaks) week(days []int, today int) [7]string {
	var week [7]string
	first := monday(today)
	for i := range week {
		week[i] = dayNone
		if day := first + i; s.current > 0 && s.start < day && day < today {
			week[i] = dayRest
		}
	}
	for _, day := range days {
		if i := day - first; 0 <= i && i < 7 {
			week[i] = dayRead
		}
	}
	return week
}
