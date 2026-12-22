package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
)

const committedDir = "../../testdata/pdf"

func TestMain(m *testing.M) {
	api.DisableConfigDir()
	os.Exit(m.Run())
}

// TestCommittedFixturesAreReproducible regenerates every fixture and checks
// the deterministic ones are byte-identical to the committed files.
func TestCommittedFixturesAreReproducible(t *testing.T) {
	dir := t.TempDir()
	if err := generate(dir, true); err != nil {
		t.Fatal(err)
	}
	for name := range plainFixtures {
		got, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		want, err := os.ReadFile(filepath.Join(committedDir, name))
		if err != nil {
			t.Fatalf("%s: committed fixture missing (run `make testdata`): %v", name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s: committed file differs from generator output (run `make testdata`)", name)
		}
	}
	for _, name := range []string{UserPasswordPDF, OwnerPasswordOnly} {
		if _, err := os.Stat(filepath.Join(committedDir, name)); err != nil {
			t.Errorf("%s: committed fixture missing: %v", name, err)
		}
	}
}

func validate(t *testing.T, name string, conf *model.Configuration) error {
	t.Helper()
	return api.ValidateFile(filepath.Join(committedDir, name), conf)
}

func pdfInfo(t *testing.T, name string, conf *model.Configuration) (title, author string, pages int, outlines, encrypted bool, fonts int) {
	t.Helper()
	f, err := os.Open(filepath.Join(committedDir, name))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if conf == nil {
		conf = model.NewDefaultConfiguration()
	}
	i, err := api.PDFInfo(f, name, nil, true, conf)
	if err != nil {
		t.Fatalf("%s: PDFInfo: %v", name, err)
	}
	return i.Title, i.Author, i.PageCount, i.Outlines, i.Encrypted, len(i.Fonts)
}

func TestCommittedFixturesProperties(t *testing.T) {
	for _, name := range []string{TextWithMetadata, TextNoMetadata, XMPOnlyMetadata, ScannedImageOnly, WithOutline, LargePages, OwnerPasswordOnly} {
		if err := validate(t, name, model.NewDefaultConfiguration()); err != nil {
			t.Errorf("%s: pdfcpu validation failed: %v", name, err)
		}
	}

	title, author, pages, _, _, fonts := pdfInfo(t, TextWithMetadata, nil)
	// pdfcpu may report the Info /Author or the first XMP dc:creator.
	if title != "Agam Sample Book" || !strings.HasPrefix(author, "Rina Pustaka") || pages != 3 || fonts == 0 {
		t.Errorf("%s: got title=%q author=%q pages=%d fonts=%d", TextWithMetadata, title, author, pages, fonts)
	}

	title, author, pages, _, _, _ = pdfInfo(t, TextNoMetadata, nil)
	if title != "" || author != "" || pages != 2 {
		t.Errorf("%s: got title=%q author=%q pages=%d", TextNoMetadata, title, author, pages)
	}

	if _, _, pages, _, _, fonts = pdfInfo(t, ScannedImageOnly, nil); pages != 2 || fonts != 0 {
		t.Errorf("%s: pages=%d fonts=%d, want 2 pages and no fonts (no text layer)", ScannedImageOnly, pages, fonts)
	}

	if _, _, pages, outlines, _, _ := pdfInfo(t, WithOutline, nil); pages != 6 || !outlines {
		t.Errorf("%s: pages=%d outlines=%v", WithOutline, pages, outlines)
	}

	if _, _, pages, _, _, _ = pdfInfo(t, LargePages, nil); pages != LargePageCount {
		t.Errorf("%s: pages=%d, want %d", LargePages, pages, LargePageCount)
	}

	// Owner password only: opens without any password, but is encrypted.
	if _, _, pages, _, enc, _ := pdfInfo(t, OwnerPasswordOnly, nil); pages != 2 || !enc {
		t.Errorf("%s: pages=%d encrypted=%v", OwnerPasswordOnly, pages, enc)
	}

	// User password: must fail without a password, succeed with it.
	if err := api.ValidateFile(filepath.Join(committedDir, UserPasswordPDF), model.NewDefaultConfiguration()); err == nil {
		t.Errorf("%s: opened without a password", UserPasswordPDF)
	}
	conf := model.NewDefaultConfiguration()
	conf.UserPW = UserPassword
	if _, _, pages, _, enc, _ := pdfInfo(t, UserPasswordPDF, conf); pages != 2 || !enc {
		t.Errorf("%s: with password pages=%d encrypted=%v", UserPasswordPDF, pages, enc)
	}

	// Broken inputs must be rejected.
	for _, name := range []string{CorruptTruncated, NotAPDF} {
		if err := api.ValidateFile(filepath.Join(committedDir, name), model.NewDefaultConfiguration()); err == nil {
			t.Errorf("%s: unexpectedly valid", name)
		}
	}
	notPDF, _ := os.ReadFile(filepath.Join(committedDir, NotAPDF))
	if bytes.HasPrefix(notPDF, []byte("%PDF-")) {
		t.Errorf("%s: must not start with %%PDF-", NotAPDF)
	}
}
