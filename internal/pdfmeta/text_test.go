package pdfmeta

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestInfoEncodings(t *testing.T) {
	tests := map[string]struct{ literal, want string }{
		"ascii":             {`(Laskar Pelangi)`, "Laskar Pelangi"},
		"escapes":           {`(a \(b\) \\ c\053\nd)`, `a (b) \ c+ d`},
		"pdfdoc":            {"(\x8dCaf\xe9\x8e \x84 \xa0)", "“Café” — €"},
		"pdfdoc octal":      {`(Caf\351)`, "Café"},
		"utf-16be":          {"<FEFF00530065006E006A0061 0020D83DDCDA>", "Senja 📚"},
		"utf-16be literal":  {`(\376\377\000A\000\()`, "A("},
		"utf-16le":          {"<FFFE41004200>", "AB"},
		"utf-16 language":   {"<FEFF001B0069006400 1B00410042>", "AB"},
		"utf-16 odd length": {"<FEFF00410042 00>", "AB"},
		"utf-8 bom":         {"(\xef\xbb\xbfCaf\xc3\xa9)", "Café"},
		"utf-8 no bom":      {"(Caf\xc3\xa9)", "Café"},
		"control and space": {"(  a\x00\x01 \t b\\r\\n\\r\\nc  )", "a b c"},
		"invisible":         {"<FEFF200B0041202E00AD0042FEFF>", "AB"},
		"decomposed":        {"<FEFF00430061006600650301>", "Café"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			m, err := extractBytes(onePage(fmt.Sprintf("<< /Title %s >>", tt.literal), ""), "fallback.pdf")
			if err != nil || m.Title != tt.want {
				t.Errorf("got %q, %v; want %q", m.Title, err, tt.want)
			}
		})
	}
}

func TestInfoFields(t *testing.T) {
	m, err := extractBytes(onePage("<< /Title 12 /Author (Budi; Siti ;budi) /Subject ( ) /Keywords (a, b;c,,A) >>", ""), "f.pdf")
	if err != nil {
		t.Fatal(err)
	}
	if m.Title != "f" || m.Subject != "" ||
		!reflect.DeepEqual(m.Authors, []string{"Budi", "Siti"}) || !reflect.DeepEqual(m.Keywords, []string{"a", "b", "c"}) {
		t.Errorf("got %+v", m)
	}
}

func TestParseXMP(t *testing.T) {
	tests := map[string]struct {
		xmp  string
		want texts
	}{
		"several descriptions and languages": {
			xmpPacket(`<rdf:Description><dc:title><rdf:Alt><rdf:li xml:lang="en">Rainbow</rdf:li><rdf:li xml:lang="x-default">Pelangi &amp; <b>Laskar</b></rdf:li></rdf:Alt></dc:title></rdf:Description>` +
				`<rdf:Description><dc:creator><rdf:Seq><rdf:li>Andrea</rdf:li><rdf:li>Siti; Budi</rdf:li></rdf:Seq></dc:creator>` +
				`<dc:subject><rdf:Bag><rdf:li>novel</rdf:li><rdf:li>fiksi</rdf:li></rdf:Bag></dc:subject><pdf:Keywords>unused</pdf:Keywords></rdf:Description>`),
			texts{title: "Pelangi & Laskar", authors: []string{"Andrea", "Siti", " Budi"}, keywords: []string{"novel", "fiksi"}},
		},
		"attribute and plain text": {
			xmpPacket(`<rdf:Description pdf:Keywords="a,b"><dc:title>Plain</dc:title><dc:description>D</dc:description></rdf:Description>`),
			texts{title: "Plain", subject: "D", keywords: []string{"a", "b"}},
		},
		"broken off": {
			strings.SplitAfter(xmpPacket(`<rdf:Description><dc:title>Kept</dc:title>|<dc:description>`), "|")[0],
			texts{title: "Kept"},
		},
		"other namespace": {`<x><title>No</title></x>`, texts{}},
		"empty":           {"", texts{}},
	}
	for name, tt := range tests {
		if got := parseXMP([]byte(tt.xmp)); fmt.Sprintf("%q", got) != fmt.Sprintf("%q", tt.want) {
			t.Errorf("%s: got %q, want %q", name, got, tt.want)
		}
	}
}

func TestChooseTitle(t *testing.T) {
	tests := []struct{ xmp, info, file, want string }{
		{"From XMP", "From Info", "f.pdf", "From XMP"},
		{"untitled", "From Info", "f.pdf", "From Info"},
		{"", "Microsoft Word - skripsi_final.docx", "Skripsi Budi.pdf", "Skripsi Budi"},
		{"", "", "", fallbackTitle},
		{"", "", ".pdf", fallbackTitle},
	}
	for _, tt := range tests {
		if got := chooseTitle(tt.xmp, tt.info, tt.file); got != tt.want {
			t.Errorf("chooseTitle(%q, %q, %q) = %q, want %q", tt.xmp, tt.info, tt.file, got, tt.want)
		}
	}
	if got := chooseTitle(strings.Repeat("é", 600), "", ""); utf8.RuneCountInString(got) != maxTitle {
		t.Errorf("long title has %d characters", utf8.RuneCountInString(got))
	}
}

func TestJunkTitle(t *testing.T) {
	for _, s := range []string{
		"", "...", "untitled", "Untitled-1", "Untitled Document", "Tanpa Judul 2", "Document1", "Dokumen baru", "Presentation1",
		"PowerPoint Presentation", "Microsoft Word - x.docx", "Microsoft Word - Bab 1", "book.indd", "main.dvi", "Laporan Akhir.DOC",
		`C:\Users\x\buku`, "file:///tmp/a", "https://example.com/a", "about:blank", "scan0001", "20190312_104455",
		"9e107d9d-372b-4d5e-9f1a-0123456789ab", "a\ufffdb",
	} {
		if !junkTitle(s) {
			t.Errorf("%q should be junk", s)
		}
	}
	for _, s := range []string{
		"1984", "2666", "Book of Songs", "The Book", "Document Engineering", "Title Deeds", "Untitled Novel by Budi", "Word Power Made Easy",
		"Node.js in Action", "ASP.NET", "吾輩は猫である", "Перевод", "C++", "Cover Her Face", "It",
	} {
		if junkTitle(s) {
			t.Errorf("%q should not be junk", s)
		}
	}
}

func TestTitleFromFilename(t *testing.T) {
	for name, want := range map[string]string{
		"clean_architecture-2nd.pdf":  "clean architecture-2nd",
		"clean-architecture.PDF":      "clean architecture",
		"Clean.Architecture.2017.pdf": "Clean Architecture 2017",
		"Laskar Pelangi (1).pdf":      "Laskar Pelangi",
		"Laskar Pelangi - Copy.pdf":   "Laskar Pelangi",
		"Go 1.25 - Panduan.pdf":       "Go 1.25 - Panduan",
		"python-3.12.pdf":             "python 3.12",
		"x.pdf.pdf":                   "x",
		`C:\buku\Senja.pdf`:           "Senja",
		"../../etc/a.pdf":             "a",
		"Bumi%20Manusia.pdf":          "Bumi Manusia",
		"100% Go.pdf":                 "100% Go",
		"a\x00b\n.pdf":                "a b",
		"1984.pdf":                    "1984",
		"___.pdf":                     "",
		"/":                           "",
	} {
		if got := titleFromFilename(name); got != want {
			t.Errorf("titleFromFilename(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestChooseAuthors(t *testing.T) {
	tests := []struct {
		xmp  []string
		info string
		want []string
	}{
		{xmp: []string{"A", "B"}, info: "C", want: []string{"A", "B"}},
		{xmp: []string{"User"}, info: "Budi Santoso, Siti Aminah", want: []string{"Budi Santoso", "Siti Aminah"}},
		{info: "Tolkien, J.R.R.", want: []string{"Tolkien, J.R.R."}},
		{info: "Budi & Siti", want: []string{"Budi & Siti"}},
		{info: "Microsoft Office User", want: nil},
		{info: "", want: nil},
	}
	for _, tt := range tests {
		if got := chooseAuthors(tt.xmp, splitAuthors(tt.info)); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("chooseAuthors(%q, %q) = %q, want %q", tt.xmp, tt.info, got, tt.want)
		}
	}
	if got := chooseAuthors(strings.Fields("a b c d e f g h i j k l m n o p q r s t u v w"), nil); len(got) != maxAuthors {
		t.Errorf("%d authors", len(got))
	}
}
