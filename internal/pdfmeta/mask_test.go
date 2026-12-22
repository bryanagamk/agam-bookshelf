package pdfmeta

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"
	"testing"
	"testing/iotest"
)

func masked(t *testing.T, file string) string {
	t.Helper()
	rs := bytes.NewReader([]byte(file))
	m, err := findMasks(context.Background(), rs, int64(len(file)), defaultLimits)
	if err != nil {
		t.Fatal(err)
	}
	view := newMaskedFile(rs, int64(len(file)), m.all(false))
	got := string(readAll(t, view))
	if _, err := view.Seek(0, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	if len(got) < 100_000 { // it reads single bytes
		if err := iotest.TestReader(view, []byte(got)); err != nil {
			t.Error(err)
		}
	}
	if len(got) != len(file) {
		t.Errorf("length changed from %d to %d", len(file), len(got))
	}
	return got
}

func readAll(t *testing.T, r io.Reader) []byte {
	t.Helper()
	b, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestMask(t *testing.T) {
	big := strings.Repeat("SECRET endobj 3 0 obj ", 20_000)
	tests := map[string]struct {
		object string
		hidden bool
	}{
		"content":           {streamBody("", "SECRET"), true},
		"big":               {streamBody("/Subtype /Image", big), true},
		"no length":         {"<< /X (SECRET) >> stream\r\nSECRET\r\nendstream", true},
		"big, no length":    {"<< >>\nstream\n" + big + "endstream", true},
		"indirect length":   {"<< /Length 6 0 R >>stream\nSECRET\nendstream", true},
		"wrong length":      {"<< /Length 2 >>stream\nSECRET\nendstream", true},
		"huge length":       {"<< /Length 999999999999999999 >>stream\nSECRET\nendstream", true},
		"endstream in data": {streamBody("", "a endstream SECRET"), true},
		"font":              {"<< /Type /Font /BaseFont /SECRET >>", true},
		"structure":         {"<</Type/StructElem/S/P/T (SECRET)>>", true},
		"page":              {"<< /Type /Page /X /SECRET /Resources << /Font << /Type /Font >> >> >>", false},
		"no type":           {"<< /Title (SECRET stream) >>", false},
		"object stream":     {streamBody("/Type /ObjStm /N 1 /First 4", "SECRET"), false},
		"xref stream":       {streamBody("/Type/XRef", "SECRET"), false},
		"xmp":               {streamBody("/Subtype /XML", "SECRET"), false},
		"no endstream":      {"<< /Length 5 >>\nstream\nSECRET", false},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			for _, pad := range []int{0, scanChunk - 60, scanChunk - 30, scanChunk - 15} { // cross a window border
				before := "%PDF-1.7\n%" + strings.Repeat("x", pad) + "\n12 0 obj"
				after := "\nendobj\n13 0 obj\n<< /Title (kept) >>\nendobj\n"
				got := masked(t, before+"\n"+tt.object+after)
				if !strings.HasPrefix(got, before) || !strings.HasSuffix(got, after[8:]) {
					t.Fatalf("pad %d: other objects changed", pad)
				}
				if strings.Contains(got, "SECRET") == tt.hidden {
					t.Errorf("pad %d: hidden = %v, want %v", pad, !tt.hidden, tt.hidden)
				}
				if tt.hidden && !strings.HasPrefix(got[len(before):], nullObject) {
					t.Errorf("pad %d: no null object: %.40q", pad, got[len(before):])
				}
			}
		})
	}
}

// Searching for the missing end of each stream must not take quadratic time.
func TestMaskManyUnterminated(t *testing.T) {
	var b strings.Builder
	for i := range 50_000 {
		fmt.Fprintf(&b, "%d 0 obj<< >>stream\n", i)
	}
	masked(t, b.String())
}
