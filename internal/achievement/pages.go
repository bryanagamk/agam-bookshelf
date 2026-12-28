package achievement

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// union returns the pages in a or b, sorted and each once.
func union(a, b []int) []int {
	all := slices.Concat(a, b)
	slices.Sort(all)
	return slices.Compact(all)
}

// formatPages writes sorted, distinct pages as they are stored: "82-93,97".
func formatPages(pages []int) string {
	var b strings.Builder
	for i := 0; i < len(pages); {
		last := i
		for last+1 < len(pages) && pages[last+1] == pages[last]+1 {
			last++
		}
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.Itoa(pages[i]))
		if last > i {
			b.WriteByte('-')
			b.WriteString(strconv.Itoa(pages[last]))
		}
		i = last + 1
	}
	return b.String()
}

// parsePages is the opposite of formatPages. It accepts nothing else, so that a
// damaged row is noticed instead of counted.
func parsePages(s string) ([]int, error) {
	if s == "" {
		return nil, nil
	}
	var pages []int
	for part := range strings.SplitSeq(s, ",") {
		from, to, isRange := strings.Cut(part, "-")
		first, err := strconv.Atoi(from)
		last := first
		if err == nil && isRange {
			last, err = strconv.Atoi(to)
		}
		previous := 0
		if len(pages) > 0 {
			previous = pages[len(pages)-1]
		}
		if err != nil || first <= previous || last < first || last > maxPage {
			return nil, fmt.Errorf("invalid pages %q", s)
		}
		for page := first; page <= last; page++ {
			pages = append(pages, page)
		}
	}
	if formatPages(pages) != s {
		return nil, fmt.Errorf("invalid pages %q", s)
	}
	return pages, nil
}
