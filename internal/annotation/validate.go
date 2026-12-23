package annotation

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/bryanagamk/agam-bookshelf/internal/annotation/mdcodec"
)

// Limits of api/components/schemas/annotations.yaml, in characters. Package
// mdcodec has the same for imports.
const (
	maxText       = 10_000 // quote and note body
	maxLabel      = 200
	maxRects      = 200
	rectTolerance = 1e-6
)

// invalidError is a 422 validation_failed.
type invalidError struct {
	fields map[string]string
	reason string // details.reason_code, "" = none
}

func (e *invalidError) Error() string { return fmt.Sprintf("invalid fields: %v", e.fields) }

// checker collects the problems of a request.
type checker struct{ invalidError }

func (c *checker) fail(field, message string) {
	if c.fields == nil {
		c.fields = map[string]string{}
	}
	c.fields[field] = message
}

// err returns nil if there were no problems.
func (c *checker) err() error {
	if len(c.fields) == 0 {
		return nil
	}
	return &c.invalidError
}

const required = "wajib diisi"

// positive checks a required id or page number.
func (c *checker) positive(field string, n *int64) int64 {
	switch {
	case n == nil:
		c.fail(field, required)
	case *n < 1:
		c.fail(field, "harus minimal 1")
	default:
		return *n
	}
	return 0
}

func (c *checker) color(color string) {
	if !slices.Contains(mdcodec.Colors, color) {
		c.fail("color", "harus salah satu dari: "+strings.Join(mdcodec.Colors, ", "))
	}
}

// text checks a quote or note body. It is stored as sent, but an export contains
// the normalised text, which must not be empty either.
func (c *checker) text(field string, s *string) string {
	switch {
	case s == nil || mdcodec.NormalizeText(*s) == "":
		c.fail(field, required)
	case utf8.RuneCountInString(*s) > maxText:
		c.fail(field, fmt.Sprintf("maksimal %d karakter", maxText))
	default:
		return *s
	}
	return ""
}

func (c *checker) body(s *string) string {
	body := c.text("body", s)
	if mdcodec.HasUnsafeLink(mdcodec.NormalizeText(body)) {
		c.fail("body", "tautan harus diawali http:, https:, mailto:, atau #")
		c.reason = string(mdcodec.ReasonUnsafeContent)
	}
	return body
}

// label returns the label as a single line, which is how it is exported.
func (c *checker) label(s string) string {
	if utf8.RuneCountInString(s) > maxLabel {
		c.fail("label", fmt.Sprintf("maksimal %d karakter", maxLabel))
	}
	return mdcodec.NormalizeLabel(s)
}

// rects checks the rectangles and returns them as compact JSON.
func (c *checker) rects(raw json.RawMessage) json.RawMessage {
	rects, problem := parseRects(raw)
	if problem != "" {
		c.fail("rects", problem)
		c.reason = string(mdcodec.ReasonInvalidRects)
		return nil
	}
	compact, err := json.Marshal(rects)
	if err != nil {
		panic(err) // the numbers are finite
	}
	return compact
}

// parseRects has the rules of mdcodec.Decode, which a test compares.
func parseRects(raw json.RawMessage) (rects []mdcodec.Rect, problem string) {
	var in [][]*float64 // pointers tell null from 0
	if len(raw) == 0 {
		return nil, required
	}
	if json.Unmarshal(raw, &in) != nil { // also for numbers beyond float64
		return nil, "harus berupa daftar [x, y, w, h]"
	}
	if len(in) == 0 || len(in) > maxRects {
		return nil, fmt.Sprintf("harus berisi 1 sampai %d rect", maxRects)
	}
	for i, numbers := range in {
		fail := func(problem string) ([]mdcodec.Rect, string) { return nil, fmt.Sprintf("rect #%d: %s", i+1, problem) }
		if len(numbers) != 4 {
			return fail("harus berisi 4 angka")
		}
		var r mdcodec.Rect
		for j, n := range numbers {
			if n == nil || *n < 0 || *n > 1 {
				return fail("setiap angka harus antara 0 dan 1")
			}
			r[j] = *n + 0 // -0 becomes 0
		}
		if r[0]+r[2] > 1+rectTolerance {
			return fail("x + w harus ≤ 1")
		}
		if r[1]+r[3] > 1+rectTolerance {
			return fail("y + h harus ≤ 1")
		}
		rects = append(rects, r)
	}
	return rects, ""
}
