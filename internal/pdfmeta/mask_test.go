package pdfmeta

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"
	"testing"
	"testing/iotest"
	"time"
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
	t.Parallel()
	big := strings.Repeat("SECRET endobj 3 0 obj ", 20_000)
	plain := strings.Repeat("SECRET obj stream ", 20_000)
	tests := map[string]struct {
		object string
		hidden bool
	}{
		"content":            {streamBody("", "SECRET"), true},
		"big":                {streamBody("/Subtype /Image", big), true},
		"no length":          {"<< /X (SECRET) >> stream\r\nSECRET\r\nendstream", true},
		"big, no length":     {"<< >>\nstream\n" + plain + "endstream", true},
		"indirect length":    {"<< /Length 6 0 R >>stream\nSECRET\nendstream", true},
		"wrong length":       {"<< /Length 2 >>stream\nSECRET\nendstream", true},
		"huge length":        {"<< /Length 999999999999999999 >>stream\nSECRET\nendstream", true},
		"endstream in data":  {streamBody("", "a endstream SECRET"), true},
		"font":               {"<< /Type /Font /BaseFont /SECRET >>", true},
		"structure":          {"<</Type/StructElem/S/P/T (SECRET)>>", true},
		"page":               {"<< /Type /Page /X /SECRET /Resources << /Font << /Type /Font >> >> >>", false},
		"no type":            {"<< /Title (SECRET stream) >>", false},
		"comments":           {"<< /Type %c >>\n/Font /X (SECRET) >> % stream", true},
		"hex name":           {"<< /Ty#70e /F#6fnt /X (SECRET) >>", true},
		"comment, stream":    {"<< /Length 6 >> % x\nstream\nSECRET\nendstream", true},
		"parentheses":        {`<< /Type /Annot /T (a \) >> (stream) endobj 5 0 obj) /X <0a> /Y (SECRET) >>`, true},
		"no endstream":       {"<< /Length 6 >>\nstream\nSECRET", true},
		"structure, no type": {"<< /S /P /P 7 0 R /K [0] /T (SECRET) >>", true},
		"number tree":        {"<< /Limits [0 1] /Nums [0 (SECRET)] >>", true},
		"info with S and P":  {"<< /S (a) /P (b) /K (c) /Title (SECRET) >>", false},
		"string >> stream":   {"<< /Title (SECRET >> stream) >>", false},
		"string endobj":      {"<< /Title (a endobj 4 0 obj << /Type /Font >> endobj SECRET) >>", false},
		"nested type":        {"<< /Title (SECRET) /X << /Type /Annot >> >>", false},
		"nested type array":  {"<< /X [<< /Type /Annot >>] /Title (SECRET) >>", false},
		"two types":          {"<< /Type /Font /Type /Page /X (SECRET) >>", false},
		"indirect type":      {"<< /Type 5 0 R /X (SECRET) >>", false},
		"type as value":      {"<< /X /Type /Font /SECRET >>", false},
		"unbalanced":         {"<< /Type /Font /X (SECRET) ]", false},
		"array":              {"[ /Type /Font (SECRET) ]", false},
		"object stream":      {streamBody("/Type /ObjStm /N 1 /First 4", "SECRET"), false},
		"damaged type":       {streamBody("/Type /X~ef /W [1 2 1] /Root 1 0 R", "SECRET"), false},
		"xref stream":        {streamBody("/Type/XRef", "SECRET"), false},
		"xmp":                {streamBody("/Subtype /XML", "SECRET"), false},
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
	t.Parallel()
	for _, body := range []string{"<< >>stream\n", "<< >>stream\nendobj ", "(", "<<", "[ stream", "<< /X <"} {
		var b strings.Builder
		for i := range 50_000 {
			fmt.Fprintf(&b, "%d 0 obj%s\n", i, body)
		}
		start := time.Now()
		masked(t, b.String())
		if d := time.Since(start); d > 20*time.Second {
			t.Errorf("%q: took %v", body, d)
		}
	}
}

// Hiding objects must not change the result, compared with pdfcpu reading the
// file as it is.
func TestMaskKeepsResult(t *testing.T) {
	const (
		tree    = "<< /Type /Pages /Count 6 /Kids [10 0 R 20 0 R] >>"
		node1   = "<< /Type /Pages /Parent 2 0 R /Count 3 /Kids [11 0 R 12 0 R 13 0 R] >>"
		node2   = "<< /Type /Pages /Parent 2 0 R /Count 3 /Kids [21 0 R 22 0 R 23 0 R] >>"
		page    = "<< /Type /Page /Parent 10 0 R /MediaBox [0 0 9 9] /Contents 30 0 R >>"
		catalog = "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>"
		info    = "<< /Title (Judul Asli) >>"
	)
	inner := string(onePage("<< /Title (Inner) >>", ""))
	tests := map[string]map[int]string{
		"outline >> stream":     {5: "<< /Title (Overloading the << and >> stream operators) >>"},
		"outline, unbalanced":   {5: `<< /Title (\)>> stream \() >>`},
		"annotation >> stream":  {5: "<< /Type /Annot /Contents (use cin >> stream) >>"},
		"info >> stream":        {3: "<< /Subject (C++ >> stream) /Title (Judul Asli) >>"},
		"info endobj":           {3: "<< /Subject (5 0 obj endobj /Type /Font endobj) /Title (Judul Asli) >>"},
		"info nested type":      {3: "<< /Title (Judul Asli) /Custom << /Type /Annot >> >>"},
		"catalog, no type":      {1: "<< /Pages 2 0 R /OpenAction << /Type /Action /S /GoTo >> >>"},
		"catalog, comment":      {1: "<< /Type % x\n/Catalog /Pages 2 0 R /OpenAction << /Type /Action /S /GoTo >> >>"},
		"pages, no type":        {10: "<< /Parent 2 0 R /Count 3 /Kids [11 0 R 12 0 R 13 0 R] /Resources << /Font << /F << /Type /Font >> >> >> >>"},
		"pages, group":          {11: "<< /Parent 10 0 R /MediaBox [0 0 9 9] /Group << /Type /Group /S /Transparency >> >>"},
		"no endstream":          {5: "<< /Length 3 >>\nstream\nabc"},
		"no endstream, length":  {5: "<< /Length 9999 >>\nstream\nabc"},
		"comment before stream": {5: "<< /Length 3 >> % x\nstream\nabc\nendstream"},
		"PDF in stream":         {5: streamBody("/Type /EmbeddedFile", inner)},
		"PDF, indirect length":  {5: "<< /Length 6 0 R >>\nstream\n" + inner + "\nendstream", 6: fmt.Sprint(len(inner))},
	}
	for name, objects := range tests {
		t.Run(name, func(t *testing.T) {
			all := map[int]string{
				1: catalog, 2: tree, 3: info, 4: "<< /Type /Outlines /First 5 0 R /Last 5 0 R >>", 5: "<< /Title (x) >>",
				10: node1, 11: page, 12: page, 13: page, 20: node2, 21: page, 22: page, 23: page, 30: streamBody("", "BT ET"),
			}
			for nr, o := range objects {
				all[nr] = o
			}
			orders := [][]int{
				{1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 20, 21, 22, 23, 30},
				{5, 6, 4, 3, 1, 2, 30, 20, 21, 22, 23, 10, 11, 12, 13},
				{30, 10, 11, 12, 13, 5, 20, 21, 22, 23, 1, 2, 3, 6, 4},
			}
			for i, order := range orders {
				var buf bytes.Buffer
				b := newBuilder(&buf)
				b.next = 31
				for _, nr := range order {
					if all[nr] != "" {
						b.set(nr, all[nr])
					}
				}
				b.info = "3 0 R"
				b.finishRoot(1)
				raw, err := parseMasked(context.Background(), bytes.NewReader(buf.Bytes()), defaultLimits)
				if err == nil && raw.pages != 6 { // pdfcpu alone cannot read all of them
					t.Errorf("order %d, not masked: %+v, %v", i, raw, err)
				}
				m, err := extractBytes(buf.Bytes(), "x.pdf")
				if err != nil || m.PageCount != 6 || m.Title != "Judul Asli" {
					t.Errorf("order %d: %+v, %v", i, m, err)
				}
			}
		})
	}
}
