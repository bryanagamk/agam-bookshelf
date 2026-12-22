// Command gen-testdata generates the PDF fixtures in testdata/pdf.
//
//	go run ./scripts/gen-testdata            # writes to testdata/pdf
//	go run ./scripts/gen-testdata -out /tmp/x
//	go run ./scripts/gen-testdata -force-encrypted   # also re-encrypt
//
// Unencrypted fixtures are byte-for-byte reproducible. Encrypted fixtures are
// produced by pdfcpu (the project's PDF library) from a deterministic source,
// but AES encryption uses random salts/IVs, so their bytes differ between runs
// while their content and properties stay the same. See testdata/pdf/README.md.
package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
)

// Passwords used by the encrypted fixtures (documented in README.md).
const (
	UserPassword  = "user-secret"
	OwnerPassword = "owner-secret"
)

// fixture names
const (
	TextWithMetadata  = "text-with-metadata.pdf"
	TextNoMetadata    = "text-no-metadata.pdf"
	XMPOnlyMetadata   = "xmp-only-metadata.pdf"
	ScannedImageOnly  = "scanned-image-only.pdf"
	WithOutline       = "with-outline.pdf"
	LargePages        = "large-320-pages.pdf"
	UserPasswordPDF   = "encrypted-user-password.pdf"
	OwnerPasswordOnly = "encrypted-owner-password-only.pdf"
	CorruptTruncated  = "corrupt-truncated.pdf"
	NotAPDF           = "not-a-pdf.pdf"
)

// LargePageCount is the number of pages in LargePages.
const LargePageCount = 320

// plainFixtures maps file name to a deterministic generator.
var plainFixtures = map[string]func() []byte{
	TextWithMetadata: textWithMetadata,
	TextNoMetadata:   textNoMetadata,
	XMPOnlyMetadata:  xmpOnlyMetadata,
	ScannedImageOnly: scannedImageOnly,
	WithOutline:      withOutline,
	LargePages:       largePages,
	CorruptTruncated: corruptTruncated,
	NotAPDF:          notAPDF,
}

func main() {
	out := flag.String("out", "testdata/pdf", "output directory")
	force := flag.Bool("force-encrypted", false,
		"re-encrypt the encrypted fixtures even if they exist (their bytes change on every run)")
	flag.Parse()
	if err := generate(*out, *force); err != nil {
		log.Fatal(err)
	}
}

// generate writes all fixtures into dir. Encrypted fixtures that already exist
// are kept unless forceEncrypted is set, to avoid pointless binary diffs.
func generate(dir string, forceEncrypted bool) error {
	// Never read or create pdfcpu's config dir in the user's home.
	api.DisableConfigDir()

	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for name, gen := range plainFixtures {
		if err := os.WriteFile(filepath.Join(dir, name), gen(), 0o644); err != nil {
			return err
		}
	}

	// Encrypted fixtures are derived from the plain text fixture.
	src := filepath.Join(dir, TextNoMetadata)
	encrypt := []struct {
		name          string
		user, owner   string
		permissionsRO bool
	}{
		{UserPasswordPDF, UserPassword, OwnerPassword, false},
		// Empty user password: opens without a password, but print/copy are
		// restricted by the owner password.
		{OwnerPasswordOnly, "", OwnerPassword, true},
	}
	for _, e := range encrypt {
		dst := filepath.Join(dir, e.name)
		if _, err := os.Stat(dst); err == nil && !forceEncrypted {
			fmt.Printf("keeping existing %s (use -force-encrypted to regenerate)\n", e.name)
			continue
		}
		conf := model.NewAESConfiguration(e.user, e.owner, 256)
		if e.permissionsRO {
			conf.Permissions = model.PermissionsNone
		}
		if err := api.EncryptFile(src, dst, conf); err != nil {
			return fmt.Errorf("encrypt %s: %w", e.name, err)
		}
	}
	return nil
}

func loremLines(seed, n int) []string {
	words := []string{
		"library", "reader", "page", "highlight", "note", "bookmark", "shelf",
		"chapter", "quiet", "paper", "margin", "index", "story", "light",
		"memory", "garden", "river", "lamp", "window", "letter",
	}
	lines := make([]string, n)
	for i := range lines {
		line := ""
		for j := 0; j < 9; j++ {
			if j > 0 {
				line += " "
			}
			line += words[(seed*7+i*5+j*3)%len(words)]
		}
		lines[i] = fmt.Sprintf("%s.", line)
	}
	return lines
}

func textPages(n int, prefix string) []page {
	pages := make([]page, n)
	for i := range pages {
		pages[i] = page{
			heading: fmt.Sprintf("%s - Page %d", prefix, i+1),
			lines:   loremLines(i, 12),
		}
	}
	return pages
}

func catalog(d *pdfDoc, pagesObj int, extra string) int {
	return d.add(fmt.Sprintf("<< /Type /Catalog /Pages %d 0 R%s >>", pagesObj, extra))
}

func xmpPacket(title, description string, creators ...string) []byte {
	lis := ""
	for _, c := range creators {
		lis += "<rdf:li>" + c + "</rdf:li>"
	}
	return []byte(`<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">` + title + `</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq>` + lis + `</rdf:Seq></dc:creator>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">` + description + `</rdf:li></rdf:Alt></dc:description>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`)
}

func textWithMetadata() []byte {
	d := newDoc(TextWithMetadata)
	pagesObj, _ := d.writePages(textPages(3, "Agam Sample Book"))
	xmp := d.addStream("/Type /Metadata /Subtype /XML",
		xmpPacket("Agam Sample Book", "A small text PDF with full metadata.", "Rina Pustaka", "Budi Santoso"), false)
	info := d.add("<< /Title (Agam Sample Book) /Author (Rina Pustaka; Budi Santoso)" +
		" /Subject (Fixture with Info dictionary and XMP metadata)" +
		" /Keywords (fixture, metadata, pdf) /Creator (agam-bookshelf gen-testdata)" +
		" /Producer (agam-bookshelf gen-testdata) /CreationDate (D:20260101000000Z) >>")
	root := catalog(d, pagesObj, fmt.Sprintf(" /Metadata %d 0 R", xmp))
	return d.bytes(root, info)
}

func textNoMetadata() []byte {
	d := newDoc(TextNoMetadata)
	pagesObj, _ := d.writePages(textPages(2, "Untitled Document"))
	return d.bytes(catalog(d, pagesObj, ""), 0)
}

func xmpOnlyMetadata() []byte {
	d := newDoc(XMPOnlyMetadata)
	pagesObj, _ := d.writePages(textPages(1, "XMP Only"))
	xmp := d.addStream("/Type /Metadata /Subtype /XML",
		xmpPacket("XMP Only Title", "Metadata only in XMP, no Info dictionary.", "Sari Metadata"), false)
	return d.bytes(catalog(d, pagesObj, fmt.Sprintf(" /Metadata %d 0 R", xmp)), 0)
}

func scannedImageOnly() []byte {
	d := newDoc(ScannedImageOnly)
	const w, h = 300, 400
	pages := make([]page, 2)
	for i := range pages {
		img := d.addStream(fmt.Sprintf("/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8", w, h),
			scanImage(w, h, i+1), true)
		pages[i] = page{image: img}
	}
	pagesObj, _ := d.writePages(pages)
	info := d.add("<< /Title (Scanned Sample) /Producer (agam-bookshelf gen-testdata) >>")
	return d.bytes(catalog(d, pagesObj, ""), info)
}

func withOutline() []byte {
	d := newDoc(WithOutline)
	titles := []string{"Chapter 1: Beginnings", "1.1 First Steps", "1.2 Second Steps",
		"Chapter 2: Middle", "2.1 Deeper", "Appendix"}
	pages := make([]page, len(titles))
	for i, t := range titles {
		pages[i] = page{heading: t, lines: loremLines(i, 10)}
	}
	pagesObj, pageObjs := d.writePages(pages)
	outline := d.writeOutline([]outlineItem{
		{title: "Chapter 1: Beginnings", page: 0, children: []outlineItem{
			{title: "1.1 First Steps", page: 1},
			{title: "1.2 Second Steps", page: 2},
		}},
		{title: "Chapter 2: Middle", page: 3, children: []outlineItem{
			{title: "2.1 Deeper", page: 4},
		}},
		{title: "Appendix", page: 5},
	}, pageObjs)
	info := d.add("<< /Title (Outline Sample) /Author (Agam Fixtures) >>")
	root := catalog(d, pagesObj, fmt.Sprintf(" /Outlines %d 0 R /PageMode /UseOutlines", outline))
	return d.bytes(root, info)
}

func largePages() []byte {
	d := newDoc(LargePages)
	pages := make([]page, LargePageCount)
	for i := range pages {
		pages[i] = page{heading: fmt.Sprintf("Large Book - Page %d", i+1), lines: loremLines(i, 3)}
	}
	pagesObj, _ := d.writePages(pages)
	info := d.add(fmt.Sprintf("<< /Title (Large Book %d Pages) /Author (Agam Fixtures) >>", LargePageCount))
	return d.bytes(catalog(d, pagesObj, ""), info)
}

// corruptTruncated is a valid header followed by a document cut in half
// (no xref, no trailer).
func corruptTruncated() []byte {
	full := textWithMetadata()
	return full[:len(full)/2]
}

// notAPDF has a .pdf extension but no %PDF- magic bytes.
func notAPDF() []byte {
	return []byte("PK\x03\x04 this is not a PDF file, it only has a .pdf extension\n")
}
