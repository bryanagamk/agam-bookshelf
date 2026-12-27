package pdfmeta

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// imprintOf writes the four values as "publisher|year|series|number".
func imprintOf(m Metadata) string {
	s := fmt.Sprintf("%s|%d|%s|", m.Publisher, m.PublishedYear, m.Series)
	if m.SeriesIndex != nil {
		s += fmt.Sprint(*m.SeriesIndex)
	}
	return s
}

// The files were made by the programs that their names tell, see the README there.
func TestImprintOfTools(t *testing.T) {
	tests := map[string]string{
		"calibre-xmp.pdf":                "Penerbit Contoh|2005|Seri Contoh|2.5",
		"exiftool-prism.pdf":             "Penerbit Contoh|2005|Seri Contoh|4",
		"weasyprint-custom-metadata.pdf": "Penerbit Contoh|2005|Seri Contoh|3",
		"typst-date.pdf":                 "|0||", // its date is /CreationDate
	}
	files, err := filepath.Glob(filepath.Join(fixtures, "tools", "*.pdf"))
	if err != nil || len(files) != len(tests) {
		t.Fatalf("found %d files, %v; the test knows %d", len(files), err, len(tests))
	}
	for _, path := range files {
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		m, err := Extract(context.Background(), f, "x.pdf")
		_ = f.Close()
		if got, want := imprintOf(m), tests[filepath.Base(path)]; err != nil || got != want {
			t.Errorf("%s: got %q, %v; want %q", filepath.Base(path), got, err, want)
		}
	}
}

// description is an rdf:Description with all namespaces of imprint.go.
func description(attributes, body string) string {
	return xmpPacket(`<rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:pdfx="http://ns.adobe.com/pdfx/1.3/"` +
		` xmlns:prism="http://prismstandard.org/namespaces/basic/3.0/" xmlns:prism12="http://prismstandard.org/namespaces/1.2/basic/"` +
		` xmlns:calibre="http://calibre-ebook.com/xmp-namespace" xmlns:calibreSI="http://calibre-ebook.com/xmp-namespace-series-index" ` +
		attributes + `>` + body + `</rdf:Description>`)
}

func dcDate(dates ...string) string {
	return "<dc:date><rdf:Seq><rdf:li>" + strings.Join(dates, "</rdf:li><rdf:li>") + "</rdf:li></rdf:Seq></dc:date>"
}

func TestImprint(t *testing.T) {
	long := strings.Repeat("p", maxName+1)
	for name, tt := range map[string]struct{ info, xmp, want string }{
		"Info": {
			info: "/Publisher (Balai Pustaka) /Year (1922) /Series (Sastra) /SeriesIndex (1.50)", want: "Balai Pustaka|1922|Sastra|1.5"},
		"Info with other names and numbers": {
			info: "/EBX_PUBLISHER (Balai) /Tahun#20Terbit 1922 /Series#20Name (Sastra) /series_number 2.5", want: "Balai|1922|Sastra|2.5"},
		"Info in UTF-16": {
			info: "/Penerbit <FEFF00530065006E006A00610020D83DDCDA>", want: "Senja 📚|0||"},
		"dates of the file": {
			info: "/CreationDate (D:20190501120000Z) /ModDate (D:20200501120000Z)",
			xmp: description(`xmp:CreateDate="2019-05-01T12:00:00Z" xmpMM:History="2018"`, "<xmp:ModifyDate>2020-05-01</xmp:ModifyDate><xmp:MetadataDate>2020-05-01</xmp:MetadataDate>"+
				"<pdfx:SourceModified>D:20190501</pdfx:SourceModified>"), want: "|0||"},
		"XMP before Info": {
			info: "/Publisher (I) /Year (1990) /Series (I) /SeriesIndex (9)",
			xmp: description("", "<dc:publisher>D</dc:publisher><pdfx:Publisher>X</pdfx:Publisher><prism:publicationDate>1991-01</prism:publicationDate>"+
				"<pdfx:Year>1992</pdfx:Year><pdfx:Series>X</pdfx:Series>"), want: "D|1991|X|"},
		"unusable XMP": {
			info: "/Publisher (I) /Year (1990) /Series (I) /SeriesIndex (9)",
			xmp: description("", "<dc:publisher>Unknown</dc:publisher><pdfx:Publisher>"+long+"</pdfx:Publisher><prism:coverDate>soon</prism:coverDate>"+
				"<calibre:series> </calibre:series><prism:seriesTitle>-</prism:seriesTitle>"), want: "I|1990|I|9"},
		"publishers": {
			xmp: description("", "<dc:publisher><rdf:Bag><rdf:li>https://example.com</rdf:li><rdf:li>s.n.</rdf:li><rdf:li>Mizan</rdf:li><rdf:li>Bentang</rdf:li></rdf:Bag></dc:publisher>"), want: "Mizan|0||"},
		"attributes": {
			xmp: description(`dc:publisher="Mizan" prism:coverDate="2008-05" prism12:seriesTitle="Sastra" prism12:seriesNumber="7"`, ""), want: "Mizan|2008|Sastra|7"},
		"codes in names": {
			xmp: description("", "<pdfx:Seriesↂ0020Number>3</pdfx:Seriesↂ0020Number><pdfx:Series>Sastra</pdfx:Series>"), want: "|0|Sastra|3"},
		"calibre before PRISM": {
			xmp: description("", `<prism:seriesTitle>P</prism:seriesTitle><prism:seriesNumber>1</prism:seriesNumber>`+
				`<calibre:series rdf:parseType="Resource"><calibreSI:series_index>2.00</calibreSI:series_index><rdf:value>C</rdf:value></calibre:series>`), want: "|0|C|2"},
		"calibre as RDF": {
			xmp: description("", `<calibre:series><rdf:Description rdf:value="C" calibreSI:series_index="2.00"/></calibre:series>`), want: "|0|C|2"},
		"calibre plain": {
			xmp: description("", `<calibre:series>C</calibre:series><calibre:series_index>10</calibre:series_index>`), want: "|0|C|10"},
		"calibre as attributes": {
			xmp: description(`calibre:series="C" calibre:series_index="0"`, ""), want: "|0|C|0"},
		"number in the name": {
			info: "/Series (Sastra [2])", want: "|0|Sastra|2"},
		"number of another series": {
			info: "/Series (Lain) /SeriesIndex (4)", xmp: description("", `<calibre:series>C</calibre:series>`), want: "|0|C|"},
		"number of the same series": {
			info: "/Series (sastra) /SeriesIndex (4)", xmp: description("", `<prism:seriesTitle>Sastra</prism:seriesTitle>`), want: "|0|Sastra|4"},
		"number without a series": {info: "/SeriesIndex (4)", want: "|0||"},
		"bad numbers":             {info: "/Series (Sastra) /SeriesIndex (-4) /SeriesNumber (NaN) /SeriesNo (1e9)", want: "|0|Sastra|"},
		"negative number":         {info: "/Series (Sastra) /SeriesIndex -4", want: "|0|Sastra|"},
		"other types":             {info: "/Publisher [(a)] /Year << /A 1 >> /Series /Name /SeriesIndex null", want: "|0||"},
		"journal": {
			xmp: description("", `<prism:publicationName>Jurnal</prism:publicationName><prism:volume>3</prism:volume><prism:number>4</prism:number>`), want: "|0||"},
		"picture in the document": {
			xmp: description("", `<xmpMM:Pantry><rdf:Bag><rdf:li rdf:parseType="Resource"><dc:publisher>Foto</dc:publisher>`+dcDate("2001")+`</rdf:li></rdf:Bag></xmpMM:Pantry><dc:publisher>Mizan</dc:publisher>`), want: "Mizan|0||"},
		"title": {info: "/Title (Sang Pemimpi \\(Laskar Pelangi, #2\\))", want: "|0|Laskar Pelangi|2"},
	} {
		t.Run(name, func(t *testing.T) {
			info := ""
			if tt.info != "" {
				info = "<< " + tt.info + " >>"
			}
			m, err := extractBytes(onePage(info, tt.xmp), "x.pdf")
			if got := imprintOf(m); err != nil || got != tt.want {
				t.Errorf("got %q, %v; want %q", got, err, tt.want)
			}
		})
	}
}

// dc:date is the year of publication only if it is not about the file.
func TestUnclearYear(t *testing.T) {
	const created = "/CreationDate (D:20260110020000+07'00')" // 9 January in UTC
	for name, tt := range map[string]struct {
		info, xmp string
		want      int
	}{
		"published":                  {created, dcDate("2005-09-01T00:00:00+07:00"), 2005},
		"published, with the clock":  {created, dcDate("2005-06-15T08:12:45.123456+00:00"), 2005}, // calibre with Google Books
		"year in the local time":     {created, dcDate("2005-01-01T00:00:00+07:00"), 2005},
		"only the year":              {created, dcDate("2026"), 2026}, // no program writes the time like this
		"only the month":             {created, dcDate("2005-09"), 2005},
		"the same moment":            {created, dcDate("2026-01-09T19:00:00Z"), 0},
		"the same day":               {created, dcDate("2026-01-10"), 0},
		"day in another time zone":   {created, dcDate("2026-01-08T23:30:00-08:00"), 0},
		"CreateDate in XMP":          {"", "<xmp:CreateDate>2026-01-10T02:00:00</xmp:CreateDate>" + dcDate("2026-01-10T02:00:01"), 0},
		"ModifyDate":                 {created, "<xmp:ModifyDate>2027-01-10</xmp:ModifyDate>" + dcDate("2027-01-10"), 0},
		"ModDate":                    {created + " /ModDate (D:20270110)", dcDate("2027-01-10"), 0},
		"a clock, nothing to check":  {"", dcDate("2026-01-10T02:00:01Z"), 0},
		"clock, only ModDate known":  {"/ModDate (D:2027)", dcDate("2026-01-10T02:00:01Z"), 0},
		"a day, nothing to check":    {"", dcDate("2005-09-01"), 2005},
		"file date and published":    {created, dcDate("2026-01-10", "2005"), 2005},
		"several years":              {created, dcDate("1999", "2005"), 0},
		"the same year twice":        {created, dcDate("2005", "2005-02-03"), 2005},
		"undefined date of calibre":  {created, dcDate("0101-01-01T00:00:00+00:00"), 0},
		"no such day":                {created, dcDate("20050-13-41"), 0},
		"clock in words":             {created, dcDate("Sat Jan 10 02:00:00 2026"), 0},
		"not a date":                 {created, dcDate("kemarin"), 0},
		"stated date goes first":     {created, dcDate("1999") + "<prism:coverDate>2005</prism:coverDate>", 2005},
		"stated date may be of file": {created, "<prism:publicationDate>2026-01-10</prism:publicationDate>", 2026},

		"day of the file, copyright":            {created, dcDate("2026-01-10") + rights("© 2026 Sari Contoh"), 2026},
		"moment of the file, copyright":         {created, dcDate("2026-01-09T19:00:00Z") + rights("Hak cipta © Sari Contoh, 2026. UU No. 28 Tahun 2014"), 2026},
		"clock, copyright":                      {"", dcDate("2026-01-10T02:00:01Z") + rights("Copyright (c) 2026"), 2026},
		"day of the file, usage terms":          {created, dcDate("2026-01-10") + `<r:UsageTerms xmlns:r="http://ns.adobe.com/xap/1.0/rights/">© 2026</r:UsageTerms>`, 2026},
		"day of the file, PRISM":                {created, dcDate("2026-01-10") + "<prism:copyrightYear>2026</prism:copyrightYear>", 2026},
		"day of the file, copyright in Info":    {created + " /Copyright (2026 Sari Contoh)", dcDate("2026-01-10"), 2026},
		"day of the file, older copyright":      {created, dcDate("2026-01-10") + rights("© 2019 Sari Contoh"), 0},
		"day of the file, range":                {created, dcDate("2026-01-10") + rights("© 2019–2026 Sari Contoh"), 0},
		"day of the file, range that begins":    {created, dcDate("2026-01-10") + rights("© 2026-2027 Sari Contoh"), 0},
		"day of the file, two notices":          {created, dcDate("2026-01-10") + rights("© 2019 Penulis. © 2026 Penerjemah"), 0},
		"day of the file, two rights":           {created + " /Rights (© 2019)", dcDate("2026-01-10") + rights("© 2026"), 0},
		"day of the file, no year":              {created, dcDate("2026-01-10") + rights("© Sari Contoh"), 0},
		"day of the file, publisher":            {created, dcDate("2026-01-10") + "<dc:publisher>Penerbit Contoh</dc:publisher>", 0},
		"copyright alone":                       {created, rights("© 2026 Sari Contoh"), 0},
		"copyright does not change a good date": {created, dcDate("2005-09-01") + rights("© 1999"), 2005},
		"copyright does not choose":             {created, dcDate("1999", "2005") + rights("© 2005"), 0},
	} {
		info := ""
		if tt.info != "" {
			info = "<< " + tt.info + " >>"
		}
		if m, err := extractBytes(onePage(info, description("", tt.xmp)), "x.pdf"); err != nil || m.PublishedYear != tt.want {
			t.Errorf("%s: got %d, %v; want %d", name, m.PublishedYear, err, tt.want)
		}
	}
}

func rights(s string) string {
	return `<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">` + s + `</rdf:li></rdf:Alt></dc:rights>`
}

func TestCopyrightYear(t *testing.T) {
	for s, want := range map[string]int{
		"© 2026 Sari": 2026, "©2026": 2026, "Copyright © 2026 by Sari": 2026, "(C) Sari 2026": 2026, "2026 Sari": 2026, "© 2026. © 2026": 2026,
		"© 2026, 2 jilid": 2026, "Hak Cipta 2026 dilindungi Undang-Undang Hak Cipta No. 28 Tahun 2014": 2026,
		"": 0, "Sari": 0, "© 2019-2026": 0, "© 2019—26": 0, "© 2019, 2026": 0, "© 2019 dan 2026": 0, "© 2019 s.d. 2026": 0, "2019 2026": 0, "© 12026": 0,
	} {
		if got := copyrightYear([]string{s}); got != want {
			t.Errorf("copyrightYear(%q) = %d, want %d", s, got, want)
		}
	}
}

func TestLanguage(t *testing.T) {
	dc := func(codes ...string) string {
		return "<dc:language><rdf:Bag><rdf:li>" + strings.Join(codes, "</rdf:li><rdf:li>") + "</rdf:li></rdf:Bag></dc:language>"
	}
	const typst = "<xmp:CreatorTool>Typst 0.15.1</xmp:CreatorTool>"
	for name, tt := range map[string]struct{ lang, xmp, want string }{
		"XMP":                {"", dc("en"), "en"},
		"XMP first":          {"jv", dc("nl"), "nl"},
		"region":             {"", dc("en-US"), "en"},
		"three letters":      {"", dc("ind"), "id"},
		"script":             {"", dc("zh-Hant-TW"), "zh-Hant"},
		"underscore, case":   {"", dc("ID_id"), "id"},
		"the same twice":     {"", dc("id", "id-ID"), "id"},
		"bilingual":          {"", dc("id", "en"), ""},
		"unknown":            {"", dc("und", "mul", "qaa", "Bahasa Indonesia", "x-default", "12", strings.Repeat("a-", 50)), ""},
		"Typst default":      {"en", typst + dc("en"), ""},
		"Typst":              {"", typst + dc("id"), "id"},
		"catalog":            {"nl-NL", "", "nl"},
		"catalog, a default": {"en-US", "", ""},
		"catalog, damaged":   {"\\377\\376x", "", ""},
		"nothing":            {"", "", ""},
	} {
		var buf bytes.Buffer
		b := newBuilder(&buf)
		extra := "/Lang (" + tt.lang + ")"
		if tt.xmp != "" {
			extra += " /Metadata " + ref(b.stream("/Type /Metadata /Subtype /XML", description("", tt.xmp)))
		}
		b.finish(b.flatPages(1), extra)
		if m, err := extractBytes(buf.Bytes(), "x.pdf"); err != nil || m.Language != tt.want {
			t.Errorf("%s: got %q, %v; want %q", name, m.Language, err, tt.want)
		}
	}
}

func TestStatedYear(t *testing.T) {
	for s, want := range map[string]int{
		"2019": 2019, " 2019-05 ": 2019, "20190501": 2019, "D:20190501120000+07'00'": 2019, "D:20190501120000Z00'00'": 2019, "2019:05:01 12:00:00": 2019,
		"Mei 2019": 2019, "12/05/2019": 2019, "© 2019": 2019, "Cetakan 3, 2019": 2019, "2019-12-31T23:00:00-08:00": 2019,
		"": 0, "0": 0, "999": 0, "0999": 0, "2101": 0, "9999-01-01": 0, "2019-2020": 0, "2019/2020": 0, "201": 0, "20191301": 0, "2019-02-30": 0,
		"-2019-": 2019, "979 2019": 0, "978-0-13-449416-6": 0, strings.Repeat(" x", 30) + "2019": 0,
	} {
		if got := statedYear(s); got != want {
			t.Errorf("statedYear(%q) = %d, want %d", s, got, want)
		}
	}
}

func TestParseIndex(t *testing.T) {
	for s, want := range map[string]float64{
		"1": 1, "0": 0, "1.00": 1, "2.5": 2.5, "2,5": 2.5, " #3 ": 3, "Vol. 4": 4, "No.5": 5, "Jilid 6": 6, "007": 7,
		"": -1, "-1": -1, "NaN": -1, "Inf": -1, "1e3": -1, "0x10": -1, "1,234": -1, "1.2.3": -1, "3/10": -1, "III": -1, "1234567": -1, "Novel 3": -1,
	} {
		got := -1.0
		if n := parseIndex(s); n != nil {
			got = *n
		}
		if got != want {
			t.Errorf("parseIndex(%q) = %v, want %v", s, got, want)
		}
	}
}

func TestSeriesInTitle(t *testing.T) {
	for title, want := range map[string]string{
		"Sang Pemimpi (Laskar Pelangi, #2)":                "Laskar Pelangi|2",
		"Sang Pemimpi (Laskar Pelangi #2)":                 "Laskar Pelangi|2",
		"The Slow Regard (The Kingkiller Chronicle, #2.5)": "The Kingkiller Chronicle|2.5",
		"Seri Detektif #2: Rahasia Loteng":                 "Seri Detektif|2",
		"Seri Buku Anak, #10: Kancil":                      "Seri Buku Anak|10",
	} {
		name, n := seriesInTitle(title)
		if n == nil || fmt.Sprintf("%s|%v", name, *n) != want {
			t.Errorf("%q: got %q, %v; want %q", title, name, n, want)
		}
	}
	for _, title := range []string{
		"", "Clean Architecture", "1984", "Judul 2", "Judul (Buku 2)", "Judul (Seri X)", "Judul (Seri X, 2)", "Judul (Seri X 2)", "(Seri X, #2)",
		"Go in Action (2nd Edition, #1)", "Bumi (Cetakan #3)", "Majalah (Edisi, #3)", "Laporan #2: Keuangan", "Issue #12: Musik",
		"Seri X #2", "Seri #2: Judul", "Seri X - 2 - Judul", "Belajar C# (C #7)x", "Judul (#2)", "Judul (1, #2)", "Judul (Seri X, #20190101)",
	} {
		if name, n := seriesInTitle(title); name != "" || n != nil {
			t.Errorf("%q: got %q, %v", title, name, n)
		}
	}
}

// Large and deeply nested XMP must take little time, and no stack.
func TestImprintHugeXMP(t *testing.T) {
	const size = maxXMP - 10_000
	fill := func(s string) string { return strings.Repeat(s, size/len(s)) }
	for name, body := range map[string]string{
		"items":            "<dc:publisher><rdf:Alt>" + fill(`<rdf:li xml:lang="x-default">P</rdf:li>`) + "</rdf:Alt></dc:publisher>",
		"dates":            "<dc:date>" + fill(`<a>2005</a>`) + "</dc:date>",
		"rights":           rights(fill("© ")) + rights(fill("2026 ")) + dcDate("2026"),
		"properties":       fill(`<dc:date>2005</dc:date>`),
		"nested":           fill("<a>"),
		"nested in series": "<calibre:series>" + fill("<a>"),
		"nested in dates":  "<dc:date>" + fill("<a>"),
		"nested history":   "<xmpMM:History>" + fill("<a>"),
		"long name":        "<dc:publisher>" + fill("P") + "</dc:publisher>",
		"long date":        "<dc:date>" + fill("2") + "</dc:date>",
		"long index":       "<calibre:series>C</calibre:series><calibre:series_index>" + fill("1") + "</calibre:series_index>",
	} {
		start := time.Now()
		m, err := extractBytes(onePage("<< /Title (T) >>", description("", body)), "x.pdf")
		if err != nil || m.Title != "T" || len(m.Publisher) > 1 {
			t.Errorf("%s: got %.200v, %v", name, m, err)
		}
		if d := time.Since(start); d > 20*time.Second {
			t.Errorf("%s: took %v", name, d)
		} else {
			t.Logf("%s: %v", name, d)
		}
	}
}
