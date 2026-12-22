package pdfmeta

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// childEnv makes the test binary extract one file and report on itself, so that
// memory and files written can be observed for the process as a whole.
const childEnv = "PDFMETA_TEST_FILE"

type childReport struct {
	Metadata Metadata
	Err      string
	IdleMB   int // resident memory before
	PeakMB   int // highest resident memory
	Millis   int64
}

func TestMain(m *testing.M) {
	path := os.Getenv(childEnv)
	if path == "" {
		os.Exit(m.Run())
	}
	f, err := os.Open(path)
	if err != nil {
		panic(err)
	}
	r := childReport{IdleMB: procMB("VmRSS")}
	start := time.Now()
	lim := defaultLimits
	lim.timeout = 5 * time.Minute // the race detector on a busy machine is slow
	r.Metadata, err = extract(context.Background(), f, filepath.Base(path), lim)
	r.Millis = time.Since(start).Milliseconds()
	if err != nil {
		r.Err = err.Error()
	}
	r.PeakMB = procMB("VmHWM")
	_ = json.NewEncoder(os.Stdout).Encode(r)
}

func procMB(field string) int {
	b, _ := os.ReadFile("/proc/self/status")
	m := regexp.MustCompile(field + `:\s+(\d+) kB`).FindSubmatch(b)
	if m == nil {
		return 0
	}
	kb, _ := strconv.Atoi(string(m[1]))
	return kb / 1024
}

// runChild also checks that nothing is written to the home, temporary and
// working directories, or to standard error.
func runChild(t *testing.T, path string) childReport {
	t.Helper()
	path, err := filepath.Abs(path)
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	cmd := exec.Command(os.Args[0])
	cmd.Dir = home
	cmd.Env = []string{childEnv + "=" + path, "HOME=" + home, "TMPDIR=" + home, "GOCOVERDIR=" + t.TempDir(), "GORACE=atexit_sleep_ms=0"}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("%v\n%s", err, stderr.String())
	}
	var r childReport
	if err := json.Unmarshal(stdout.Bytes(), &r); err != nil {
		t.Fatalf("output %q: %v", stdout.String(), err)
	}
	if stderr.Len() > 0 {
		t.Errorf("wrote to stderr: %s", stderr.String())
	}
	if files, err := os.ReadDir(home); err != nil || len(files) > 0 {
		t.Errorf("wrote files: %v, %v", files, err)
	}
	return r
}

func TestWritesNothing(t *testing.T) {
	for _, name := range []string{"text-with-metadata.pdf", "encrypted-owner-password-only.pdf", "corrupt-truncated.pdf"} {
		runChild(t, filepath.Join(fixtures, name))
	}
}

func writeFile(t *testing.T, name string, write func(b *builder)) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	w := bufio.NewWriter(f)
	write(newBuilder(w))
	if err := w.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

// noise is incompressible, like a JPEG.
func noise(n int) string {
	var s strings.Builder
	_, _ = io.CopyN(&s, rand.NewChaCha8([32]byte{}), int64(n))
	return s.String()
}

// scanPDF has one big image per page.
func scanPDF(pages, imageSize int) func(*builder) {
	return func(b *builder) {
		image := noise(imageSize)
		tree := b.reserve()
		var kids strings.Builder
		for i := range pages {
			img := b.stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /DCTDecode", strconv.Itoa(i)+image)
			fmt.Fprintf(&kids, "%d 0 R ", b.add(fmt.Sprintf("<< /Type /Page /Parent %d 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /I %d 0 R >> >> >>", tree, img)))
		}
		b.set(tree, fmt.Sprintf("<< /Type /Pages /Count %d /Kids [%s] >>", pages, kids.String()))
		b.info = ref(b.add("<< /Title (Big) >>"))
		b.finish(tree, "")
	}
}

// textPDF has many pages with a small content stream and annotations each.
func textPDF(pages, contentSize int, objStm bool) func(*builder) {
	return func(b *builder) {
		b.useObjStm = objStm
		content := noise(contentSize)
		root := b.reserve()
		var nodes strings.Builder
		for done := 0; done < pages; done += 100 {
			tree := b.reserve()
			var kids strings.Builder
			for range 100 {
				a1 := b.add("<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /Border [0 0 0] /Dest [1 0 R /XYZ 0 0 0] >>")
				a2 := b.add("<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /Border [0 0 0] /Dest [1 0 R /XYZ 0 0 0] >>")
				c := b.stream("", content)
				fmt.Fprintf(&kids, "%d 0 R ", b.add(fmt.Sprintf(
					"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 612 792] /Contents %d 0 R /Annots [%d 0 R %d 0 R] /Resources << /ProcSet [/PDF /Text] >> >>", tree, c, a1, a2)))
			}
			b.set(tree, fmt.Sprintf("<< /Type /Pages /Parent %d 0 R /Count 100 /Kids [%s] >>", root, kids.String()))
			fmt.Fprintf(&nodes, "%d 0 R ", tree)
		}
		b.set(root, fmt.Sprintf("<< /Type /Pages /Count %d /Kids [%s] >>", pages, nodes.String()))
		b.info = ref(b.add("<< /Title (Big) >>"))
		b.finish(root, "")
	}
}

// taggedPDF has structure elements, a big number tree and one image per page.
func taggedPDF(pages, imageSize, elements int) func(*builder) {
	return func(b *builder) {
		var nums strings.Builder
		for i := range elements {
			fmt.Fprintf(&nums, "%d [%d 0 R] ", i, b.add("<< /Type /StructElem /S /P /P 1 0 R /Pg 2 0 R /K [0 1] /A << /O /Layout /SpaceBefore 0.24 >> >>"))
		}
		b.add("<< /Nums [" + nums.String() + "] >>")
		scanPDF(pages, imageSize)(b)
	}
}

// Peak resident memory of a whole process for files of 190 MB. The race
// detector is slow and multiplies memory, so with it the files are half as big
// and the limit is higher, but still below what loading the file would need.
func TestMemoryBigFiles(t *testing.T) {
	if testing.Short() || runtime.GOOS != "linux" {
		t.Skip("writes files of 200 MB and reads /proc")
	}
	const size, n = bigFileSize, bigFileSize / 1_000_000
	for _, tt := range []struct {
		name  string
		pages int
		write func(*builder)
	}{
		{"scans", 2 * n, scanPDF(2*n, 500_000)},
		{"4 huge images", 4, scanPDF(4, size/4)},
		{"text pages", 25 * n, textPDF(25*n, 40_000, false)},
		{"text pages, object streams", 25 * n, textPDF(25*n, 40_000, true)},
		{"tagged", 5 * n, taggedPDF(5*n, 200_000, bigElements)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel() // each is measured in its own process
			path := writeFile(t, "big.pdf", tt.write)
			r := runChild(t, path)
			t.Logf("%d MB, %d pages: idle %d MB, peak %d MB, %d ms", r.Metadata.Size>>20, tt.pages, r.IdleMB, r.PeakMB, r.Millis)
			if r.Err != "" || r.Metadata.PageCount != tt.pages || r.Metadata.Title != "Big" || r.Metadata.Size < size*19/20 {
				t.Errorf("got %+v", r)
			}
			if limit := memoryLimitMB; r.PeakMB > limit {
				t.Errorf("peak %d MB, limit %d MB", r.PeakMB, limit)
			}
		})
	}
}
