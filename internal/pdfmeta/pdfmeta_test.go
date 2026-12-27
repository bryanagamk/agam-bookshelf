package pdfmeta

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
)

const fixtures = "../../testdata/pdf"

func extractBytes(b []byte, name string) (Metadata, error) {
	return Extract(context.Background(), bytes.NewReader(b), name)
}

func TestExtractFixtures(t *testing.T) {
	tests := map[string]struct {
		want Metadata
		err  error
	}{
		"text-with-metadata.pdf": {want: Metadata{
			Title: "Agam Sample Book", Authors: []string{"Rina Pustaka", "Budi Santoso"},
			Subject: "A small text PDF with full metadata.", Keywords: []string{"fixture", "metadata", "pdf"}, PageCount: 3,
		}},
		"text-no-metadata.pdf": {want: Metadata{Title: "text no metadata", PageCount: 2}},
		"xmp-only-metadata.pdf": {want: Metadata{
			Title: "XMP Only Title", Authors: []string{"Sari Metadata"},
			Subject: "Metadata only in XMP, no Info dictionary.", PageCount: 1,
		}},
		"scanned-image-only.pdf":            {want: Metadata{Title: "Scanned Sample", PageCount: 2}},
		"with-outline.pdf":                  {want: Metadata{Title: "Outline Sample", Authors: []string{"Agam Fixtures"}, PageCount: 6}},
		"large-320-pages.pdf":               {want: Metadata{Title: "Large Book 320 Pages", Authors: []string{"Agam Fixtures"}, PageCount: 320}},
		"encrypted-owner-password-only.pdf": {want: Metadata{Title: "encrypted owner password only", PageCount: 2}},
		"encrypted-user-password.pdf":       {err: ErrPasswordRequired},
		"corrupt-truncated.pdf":             {err: ErrInvalidPDF},
		"not-a-pdf.pdf":                     {err: ErrInvalidPDF},
	}
	files, err := filepath.Glob(filepath.Join(fixtures, "*.pdf"))
	if err != nil || len(files) != len(tests) {
		t.Fatalf("found %d fixtures, %v; the test knows %d", len(files), err, len(tests))
	}
	for _, path := range files {
		name := filepath.Base(path)
		t.Run(name, func(t *testing.T) {
			tt, ok := tests[name]
			if !ok {
				t.Fatal("fixture unknown to the test")
			}
			f, err := os.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = f.Close() }()
			got, err := Extract(context.Background(), f, name)
			if !errors.Is(err, tt.err) {
				t.Fatalf("err = %v, want %v", err, tt.err)
			}
			if err == nil {
				b, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				sum := sha256.Sum256(b)
				tt.want.SHA256, tt.want.Size = hex.EncodeToString(sum[:]), int64(len(b))
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

// encrypt uses pdfcpu. Not parallel: api has global configuration.
func encrypt(t testing.TB, b []byte, user, owner string, aes bool, bits int) []byte {
	t.Helper()
	api.DisableConfigDir()
	conf := model.NewRC4Configuration(user, owner, bits)
	if aes {
		conf = model.NewAESConfiguration(user, owner, bits)
	}
	var out bytes.Buffer
	if err := api.Encrypt(bytes.NewReader(b), &out, conf); err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	return out.Bytes()
}

func TestExtractEncrypted(t *testing.T) {
	plain := onePage("<< /Title (Rahasia Umum) /Author (Siti Aminah) >>", "")
	for _, c := range []struct {
		name string
		aes  bool
		bits int
	}{{"RC4-40", false, 40}, {"RC4-128", false, 128}, {"AES-128", true, 128}, {"AES-256", true, 256}} {
		t.Run(c.name, func(t *testing.T) {
			b := encrypt(t, plain, "", "owner", c.aes, c.bits)
			if !bytes.Contains(b, []byte("/Encrypt")) {
				t.Fatal("not encrypted")
			}
			m, err := extractBytes(b, "x.pdf")
			if err != nil {
				t.Fatalf("owner password only: %v", err)
			}
			if m.Title != "Rahasia Umum" || !reflect.DeepEqual(m.Authors, []string{"Siti Aminah"}) || m.PageCount != 1 {
				t.Errorf("owner password only: %+v", m)
			}
			for _, owner := range []string{"owner", "user"} {
				if _, err := extractBytes(encrypt(t, plain, "user", owner, c.aes, c.bits), "x.pdf"); !errors.Is(err, ErrPasswordRequired) {
					t.Errorf("user password, owner password %q: err = %v", owner, err)
				}
			}
		})
	}
}

func TestExtractObjectStreams(t *testing.T) {
	var buf bytes.Buffer
	b := newBuilder(&buf)
	b.useObjStm = true
	b.info = ref(b.add("<< /Title (Packed) >>"))
	b.finish(b.flatPages(250), "")
	m, err := extractBytes(buf.Bytes(), "x.pdf")
	if err != nil || m.Title != "Packed" || m.PageCount != 250 {
		t.Errorf("got %+v, %v", m, err)
	}
}

func TestExtractIncrementalUpdate(t *testing.T) {
	b := onePage("<< /Title (Old) >>", "") // Info is object 1
	at := len(b)
	prev := string(b[bytes.LastIndex(b, []byte("startxref\n"))+10:])
	prev = prev[:strings.IndexByte(prev, '\n')]
	b = append(b, "1 0 obj\n<< /Title (New) >>\nendobj\n"...)
	xref := len(b)
	b = append(b, fmt.Sprintf("xref\n1 1\n%010d 00000 n \ntrailer\n<< /Size 6 /Root 5 0 R /Info 1 0 R /Prev %s >>\nstartxref\n%d\n%%%%EOF\n", at, prev, xref)...)
	if m, err := extractBytes(b, "x.pdf"); err != nil || m.Title != "New" {
		t.Errorf("got %+v, %v", m, err)
	}
}

func TestExtractBrokenXMP(t *testing.T) {
	for name, stream := range map[string]string{
		"not XML":        streamBody("/Type /Metadata /Subtype /XML", "garbage <<<"),
		"bad compressed": streamBody("/Type /Metadata /Subtype /XML /Filter /FlateDecode", "garbage"),
		"bomb":           streamBody("/Type /Metadata /Subtype /XML /Filter /FlateDecode", deflate(strings.Repeat(" ", 2*maxXMPDecoded))),
		"too long":       streamBody("/Type /Metadata /Subtype /XML", strings.Repeat(" ", 2*maxXMP)),
	} {
		var buf bytes.Buffer
		b := newBuilder(&buf)
		b.info = ref(b.add("<< /Title (From Info) >>"))
		b.finish(b.flatPages(1), "/Metadata "+ref(b.add(stream)))
		if m, err := extractBytes(buf.Bytes(), "x.pdf"); err != nil || m.Title != "From Info" {
			t.Errorf("%s: got %+v, %v", name, m, err)
		}
	}
}

func TestExtractPageTree(t *testing.T) {
	const page = "<< /Type /Page /MediaBox [0 0 1 1] >>"
	tests := map[string]struct {
		objects []string // numbered from 1; 1 is the root of the tree
		pages   int
	}{
		"nested":          {[]string{"<< /Type /Pages /Count 3 /Kids [2 0 R 3 0 R] >>", page, "<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>", page, page}, 3},
		"wrong count":     {[]string{"<< /Type /Pages /Count 99999999 /Kids [2 0 R 3 0 R] >>", page, page}, 2},
		"negative count":  {[]string{"<< /Type /Pages /Count -1 /Kids [2 0 R] >>", page}, 1},
		"no count":        {[]string{"<< /Type /Pages /Kids [2 0 R] >>", page}, 1},
		"cycle and page":  {[]string{"<< /Type /Pages /Count 9 /Kids [2 0 R 3 0 R] >>", page, "<< /Type /Pages /Count 7 /Kids [1 0 R 3 0 R] >>"}, 1},
		"listed twice":    {[]string{"<< /Type /Pages /Count 4 /Kids [2 0 R 4 0 R] >>", "<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R] >>", "<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>", page, page}, 4},
		"only cycle":      {[]string{"<< /Type /Pages /Count 9 /Kids [1 0 R] >>"}, 0},
		"empty":           {[]string{"<< /Type /Pages /Count 0 /Kids [] >>"}, 0},
		"no such objects": {[]string{"<< /Type /Pages /Count 3 /Kids [7 0 R 8 0 R] >>"}, 0},
		"not a dict":      {[]string{"[1 2 3]"}, 0},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			var buf bytes.Buffer
			b := newBuilder(&buf)
			for _, o := range tt.objects {
				b.add(o)
			}
			b.finish(1, "")
			m, err := extractBytes(buf.Bytes(), "x.pdf")
			if tt.pages == 0 {
				if !errors.Is(err, ErrInvalidPDF) {
					t.Errorf("got %+v, %v", m, err)
				}
			} else if err != nil || m.PageCount != tt.pages {
				t.Errorf("got %+v, %v; want %d pages", m, err, tt.pages)
			}
		})
	}
}

// Each node lists the next one twice: 2^40 pages in a small file.
func TestExtractSharedNodes(t *testing.T) {
	var buf bytes.Buffer
	b := newBuilder(&buf)
	for i := range 40 {
		b.add(fmt.Sprintf("<< /Type /Pages /Count 9 /Kids [%d 0 R %d 0 R] >>", i+2, i+2))
	}
	b.add("<< /Type /Page /MediaBox [0 0 1 1] >>")
	b.finish(1, "")
	if _, err := extractBytes(buf.Bytes(), "x.pdf"); !errors.Is(err, ErrTooComplex) {
		t.Errorf("err = %v", err)
	}
}

// Every truncated or altered file must end quickly in a result or in one of
// the errors for bad files.
func TestExtractDamaged(t *testing.T) {
	var packed bytes.Buffer
	b := newBuilder(&packed)
	b.useObjStm = true
	b.info = ref(b.add("<< /Title (Packed) >>"))
	b.finish(b.flatPages(5), "")
	withMetadata, err := os.ReadFile(filepath.Join(fixtures, "text-with-metadata.pdf"))
	if err != nil {
		t.Fatal(err)
	}
	check := func(b []byte, what string) {
		start := time.Now()
		_, err := extractBytes(b, "x.pdf")
		if err != nil && !errors.Is(err, ErrInvalidPDF) && !errors.Is(err, ErrPasswordRequired) && !errors.Is(err, ErrTooComplex) && !errors.Is(err, ErrResourceLimit) {
			t.Errorf("%s: %v", what, err)
		}
		if d := time.Since(start); d > 20*time.Second {
			t.Errorf("%s: took %v", what, d)
		}
	}
	for i, file := range [][]byte{withMetadata, packed.Bytes(), encrypt(t, withMetadata, "", "o", true, 256)} {
		for n := 0; n < len(file); n += 37 {
			check(file[:n], fmt.Sprintf("file %d cut at %d", i, n))
			altered := bytes.Clone(file)
			altered[n] ^= 0x15
			check(altered, fmt.Sprintf("file %d altered at %d", i, n))
		}
	}
	check(nil, "empty")
}

func TestExtractBrokenXRef(t *testing.T) {
	b := onePage("<< /Title (Repaired) >>", "")
	i := bytes.LastIndex(b, []byte("startxref\n"))
	b = append(b[:i:i], "startxref\n5\n%%EOF\n"...)
	if m, err := extractBytes(b, "x.pdf"); err != nil || m.Title != "Repaired" || m.PageCount != 1 {
		t.Errorf("got %+v, %v", m, err)
	}
}

func TestExtractLimits(t *testing.T) {
	big := func(objStm bool, pages int) []byte {
		var buf bytes.Buffer
		b := newBuilder(&buf)
		b.useObjStm = objStm
		b.finish(b.flatPages(pages), "")
		return buf.Bytes()
	}
	tests := map[string]struct {
		file   []byte
		change func(*limits)
		err    error
	}{
		"time":           {big(false, 2000), func(l *limits) { l.timeout = time.Nanosecond }, ErrResourceLimit},
		"memory":         {big(false, 40_000), func(l *limits) { l.heapGrowth = 1 }, ErrResourceLimit},
		"objects":        {big(false, 100), func(l *limits) { l.objects = 50 }, ErrTooComplex},
		"object streams": {big(true, 1000), func(l *limits) { l.keptBytes = 100 }, ErrTooComplex},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			lim := defaultLimits
			tt.change(&lim)
			_, err := extract(context.Background(), bytes.NewReader(tt.file), "x.pdf", lim)
			if !errors.Is(err, tt.err) {
				t.Errorf("err = %v", err)
			}
		})
	}
}

// A stack overflow would end the process; it cannot be recovered from.
func TestExtractDeepNesting(t *testing.T) {
	for _, unit := range []string{"[", "<</A ", "("} {
		deep := strings.Repeat(unit, 500_000)
		for _, objStm := range []bool{false, true} {
			var info, catalog, tree bytes.Buffer
			b := newBuilder(&info)
			b.useObjStm = objStm
			b.info = ref(b.add(deep))
			b.finish(b.flatPages(1), "")
			b = newBuilder(&catalog)
			b.useObjStm = objStm
			b.finish(b.flatPages(1), "/X "+deep)
			b = newBuilder(&tree)
			b.useObjStm = objStm
			b.finish(b.add(deep), "")
			for i, file := range [][]byte{info.Bytes(), catalog.Bytes(), tree.Bytes()} {
				_, err := extractBytes(file, "x.pdf")
				if err != nil && !errors.Is(err, ErrInvalidPDF) && !errors.Is(err, ErrResourceLimit) {
					t.Errorf("%q, file %d: %v", unit, i, err)
				}
			}
		}
	}
	trailer := append(onePage("", ""), "trailer\n<< /X "+strings.Repeat("[", 500_000)+"\nstartxref\n5\n%%EOF"...)
	if _, err := extractBytes(trailer, "x.pdf"); err != nil && !errors.Is(err, ErrInvalidPDF) {
		t.Errorf("trailer: %v", err)
	}
}

func TestExtractConcurrent(t *testing.T) {
	file := onePage("<< /Title (Same) >>", "")
	errs := make(chan error)
	const n = 8
	for range n {
		go func() {
			m, err := extractBytes(file, "x.pdf")
			if err == nil && m.Title != "Same" {
				err = fmt.Errorf("title %q", m.Title)
			}
			errs <- err
		}()
	}
	for range n {
		if err := <-errs; err != nil {
			t.Error(err)
		}
	}
}

func TestExtractContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	file := onePage("", "")
	if _, err := Extract(ctx, bytes.NewReader(file), "x.pdf"); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled before: %v", err)
	}

	// Cancel at each read in turn. Afterwards rs must not be used.
	for n := 1; ; n++ {
		ctx, cancel := context.WithCancel(context.Background())
		rs := &hookReader{ReadSeeker: bytes.NewReader(file)}
		rs.hook = func(calls int) error {
			if calls == n {
				cancel()
			}
			return nil
		}
		_, err := Extract(ctx, rs, "x.pdf")
		calls := rs.calls // the race detector would notice a concurrent use
		cancel()
		if calls < n {
			if err != nil {
				t.Errorf("not canceled: %v", err)
			}
			break
		}
		// Canceling at the very last read may be too late.
		if err != nil && !errors.Is(err, context.Canceled) {
			t.Errorf("canceled at read %d: %v", n, err)
		}
	}
}

// A failing disk is not the fault of the file.
func TestExtractReadError(t *testing.T) {
	file := onePage("", "")
	errDisk := errors.New("disk failure")
	for n := 1; ; n++ {
		rs := &hookReader{ReadSeeker: bytes.NewReader(file)}
		rs.hook = func(calls int) error {
			if calls == n {
				return errDisk
			}
			return nil
		}
		_, err := Extract(context.Background(), rs, "x.pdf")
		if rs.calls < n {
			break
		}
		if !errors.Is(err, errDisk) || errors.Is(err, ErrInvalidPDF) {
			t.Errorf("failure of read %d: %v", n, err)
		}
	}
}

type hookReader struct {
	io.ReadSeeker
	calls int
	hook  func(calls int) error
}

func (r *hookReader) Read(p []byte) (int, error) {
	r.calls++
	if err := r.hook(r.calls); err != nil {
		return 0, err
	}
	return r.ReadSeeker.Read(p)
}

type panicReader struct{ io.ReadSeeker }

func (panicReader) Read([]byte) (int, error) { panic("boom") }

func TestParsePanic(t *testing.T) {
	b := onePage("", "")
	if _, err := parse(context.Background(), panicReader{bytes.NewReader(b)}, int64(len(b)), defaultLimits); !errors.Is(err, ErrInvalidPDF) {
		t.Errorf("err = %v", err)
	}
}

func FuzzExtract(f *testing.F) {
	files, _ := filepath.Glob(filepath.Join(fixtures, "*.pdf"))
	for _, path := range files {
		if b, err := os.ReadFile(path); err == nil && len(b) < 20_000 {
			f.Add(b)
		}
	}
	f.Add(onePage("<< /Title (x) >>", xmpPacket(`<rdf:Description pdf:Keywords="a"/>`)))
	tools, _ := filepath.Glob(filepath.Join(fixtures, "tools", "*.pdf"))
	for _, path := range tools {
		if b, err := os.ReadFile(path); err == nil {
			f.Add(b)
		}
	}
	f.Add(onePage("<< /Publisher (P) /Year 2005 /Series (S #2) /SeriesIndex (1.5) /CreationDate (D:20260101) >>",
		description(`dc:publisher="P" calibre:series="S"`, dcDate("2005-01-02T03:04:05Z")+"<calibre:series><rdf:value>S</rdf:value></calibre:series>")))
	var packed bytes.Buffer
	b := newBuilder(&packed)
	b.useObjStm = true
	b.finish(b.flatPages(3), "")
	f.Add(packed.Bytes())
	f.Fuzz(func(t *testing.T, b []byte) {
		start := time.Now()
		m, err := extractBytes(b, "x.pdf")
		if d := time.Since(start); d > 5*time.Second {
			t.Fatalf("took %v: %v", d, err)
		}
		switch {
		case errors.Is(err, ErrInvalidPDF), errors.Is(err, ErrPasswordRequired), errors.Is(err, ErrTooComplex), errors.Is(err, ErrResourceLimit):
		case err != nil:
			t.Fatalf("unexpected error: %v", err)
		case m.PageCount < 1 || m.Title == "" || m.Size != int64(len(b)):
			t.Fatalf("bad result: %+v", m)
		default:
			checkImprint(t, m)
		}
	})
}

// FuzzImprint fuzzes the metadata only, which FuzzExtract rarely changes in a
// meaningful way.
func FuzzImprint(f *testing.F) {
	f.Add(description(`calibre:series="S"`, dcDate("2005")+"<calibre:series><rdf:value>S</rdf:value><calibreSI:series_index>1</calibreSI:series_index></calibre:series>"), "2005-01-02T03:04:05+07:00", "S, #2")
	f.Add(description("", "<prism:publicationDate><rdf:Bag><rdf:li rdf:parseType='Resource'><prism:date>2005</prism:date></rdf:li></rdf:Bag></prism:publicationDate>"), "D:20050102030405+07'00'", "Judul (Seri X, #2)")
	f.Fuzz(func(t *testing.T, xmp, date, name string) {
		x := parseXMP([]byte(xmp))
		info := texts{custom: imprint{publishers: []string{name}, dates: []string{date}, series: []string{name}, indexes: []string{name}}, created: []string{date}}
		var m Metadata
		m.Publisher = choosePublisher(x.dc, x.custom, info.custom)
		m.PublishedYear = chooseYear(x, info)
		m.Series, m.SeriesIndex = chooseSeries(name, x.calibre, x.prism, x.custom, info.custom)
		m.Language = chooseLanguage(x, info, name)
		if y := copyrightYear([]string{name, date}); y != 0 && (y < minYear || y > maxYear) {
			t.Fatalf("bad copyright: %d", y)
		}
		checkImprint(t, m)
	})
}

func checkImprint(t *testing.T, m Metadata) {
	t.Helper()
	n := m.SeriesIndex
	if m.Language != "" && !regexp.MustCompile(`^[a-z]{2,3}(-[A-Z][a-z]{3})?$`).MatchString(m.Language) {
		t.Fatalf("bad language: %q", m.Language)
	}
	if len([]rune(m.Publisher)) > maxName || len([]rune(m.Series)) > maxName || !utf8.ValidString(m.Publisher+m.Series) ||
		m.PublishedYear != 0 && (m.PublishedYear < minYear || m.PublishedYear > maxYear) ||
		n != nil && (m.Series == "" || !(*n >= 0 && *n < 1e6)) {
		t.Fatalf("bad imprint: %+v", m)
	}
}
