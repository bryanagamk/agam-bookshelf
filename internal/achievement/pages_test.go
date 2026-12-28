package achievement

import (
	"math/rand/v2"
	"slices"
	"testing"
)

func TestPages(t *testing.T) {
	for _, tt := range []struct {
		stored string
		add    []int
		want   string
	}{
		{"", []int{84, 82, 83, 82}, "82-84"},
		{"82-84", []int{85, 90}, "82-85,90"},
		{"82-85,90", []int{86, 87, 88, 89}, "82-90"},
		{"5", []int{4, 6}, "4-6"},
		{"5", []int{1, 9}, "1,5,9"},
		{"1-2,4-5", []int{3}, "1-5"},
		{"1-5", []int{2, 3}, "1-5"},
		{"7", []int{maxPage, maxPage - 1}, "7,99999-100000"},
	} {
		stored, err := parsePages(tt.stored)
		if err != nil {
			t.Fatal(err)
		}
		if got := formatPages(union(stored, tt.add)); got != tt.want {
			t.Errorf("%q + %v = %q, want %q", tt.stored, tt.add, got, tt.want)
		}
	}
}

// Random sets, compared with a map.
func TestPagesRandom(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2)) // repeatable on purpose
	for range 2000 {
		stored, set := "", map[int]bool{}
		for range 4 {
			var add []int
			for range 1 + r.IntN(20) {
				page := 1 + r.IntN(40)
				add = append(add, page)
				set[page] = true
			}
			pages, err := parsePages(stored)
			if err != nil {
				t.Fatal(err)
			}
			stored = formatPages(union(pages, add))
		}
		var want []int
		for page := 1; page <= 40; page++ {
			if set[page] {
				want = append(want, page)
			}
		}
		if got, err := parsePages(stored); err != nil || !slices.Equal(got, want) {
			t.Fatalf("%q is %v, %v, want %v", stored, got, err, want)
		}
	}
}

func TestDamagedPages(t *testing.T) {
	for _, s := range []string{"0", "-3", "3-", "x", "1,", ",1", "5-4", "3-3", "1-2,3", "5,1", "1,1", "1-3,2-4", "+1", "01", " 1", "1-2-3", "1-100001", "1-99999999999"} {
		if pages, err := parsePages(s); err == nil {
			t.Errorf("%q accepted as %v", s, pages)
		}
	}
}
