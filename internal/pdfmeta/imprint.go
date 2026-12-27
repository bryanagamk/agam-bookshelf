package pdfmeta

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/types"
	"golang.org/x/text/language"
)

// This file finds the publisher, the year of publication and the series. A value
// that is damaged, too long or doubtful is dropped, never guessed or shortened,
// and then the next place is tried.
//
// Publisher:
//  1. XMP dc:publisher
//  2. a custom property (below) in XMP, then in the Info dictionary
//
// Year:
//  1. XMP prism:publicationDate, then prism:coverDate
//  2. a custom property in XMP, then in the Info dictionary
//  3. XMP dc:date; if it looks like the time at which the file was made, only
//     together with a copyright of the same year, see unclearYear
//
// CreationDate, ModDate, xmp:CreateDate and the like are about the file. They are
// only used to recognize such a dc:date.
//
// Series, with a number only from the same place or from one that names the same
// series:
//  1. XMP calibre:series
//  2. XMP prism:seriesTitle and prism:seriesNumber
//  3. a custom property in XMP, then in the Info dictionary
//
// Not from the title: "Modul Kalkulus (Pertemuan #3)" looks like a series but has none.
//
// Language, see chooseLanguage:
//  1. XMP dc:language
//  2. /Lang of the document catalog
//
// prism:publicationName and prism:volume are not used: they are about the journal
// or book that an article is part of.
//
// What programs write. Checked with files that they made (testdata/pdf/tools) or
// in their source code:
//   - calibre: dc:publisher; dc:date, which is the published date, but the reader
//     of calibre falls back to xmp:CreateDate; and calibre:series, a resource with
//     rdf:value and calibreSI:series_index (ebooks/metadata/xmp.py). Nothing of
//     this is in the Info dictionary.
//   - LaTeX: dc:publisher and dc:date from pdfpublisher and pdfdate (l3pdfmeta).
//     No series.
//   - ExifTool: whatever the user sets, with prism:publicationDate as a list of
//     structures (its table for PRISM 3.0).
//   - WeasyPrint: with custom metadata, any <meta name> of the HTML as a key of the
//     Info dictionary, for example /Publisher.
//   - Apache FOP: dc:date is the creation date of the file (PDFMetadata.java).
//   - Typst and LibreOffice: none of the four; a date is the creation date. Both
//     write a language that nobody chose: Typst "en", also as dc:language, and
//     LibreOffice the one of the system, as /Lang.
//
// Not checked, from memory: Acrobat repeats custom keys of the Info dictionary as
// pdfx properties, with a code such as ↂ0020 for characters that XML does not allow
// in names; some old e-books have /EBX_PUBLISHER. That people name custom
// properties like the others in custom is a guess, but such a name can hardly
// mean anything else.

// Limits of BookUpdate in api/components/schemas/books.yaml.
const (
	maxName = 200  // publisher, series
	minYear = 1450 // no printed book is older, but Islamic years are lower: 1448 is 2026
	maxYear = 2100

	// maxValues bounds the candidates that are kept for one field.
	maxValues = 20
)

// imprint is what one place says, not cleaned, in the order found.
type imprint struct {
	publishers, dates, series, indexes []string
	rights                             []string // copyright notices
}

// custom returns where the value of a custom property goes, or nil. The names are
// compared by their letters and digits only: "Series Index", "series_index".
func (i *imprint) custom(name string) *[]string {
	name = escapedChar.ReplaceAllString(name, "")
	switch strings.ToLower(strings.Map(func(r rune) rune {
		if isAlnum(r) {
			return r
		}
		return -1
	}, name)) {
	case "publisher", "ebxpublisher", "penerbit":
		return &i.publishers
	case "year", "publicationyear", "publishedyear", "yearpublished",
		"publicationdate", "publisheddate", "datepublished", "pubdate", "tahunterbit", "tanggalterbit":
		return &i.dates
	case "series", "seriesname", "seriestitle", "bookseries", "seri", "namaseri":
		return &i.series
	case "copyright", "copyrightnotice", "rights", "hakcipta":
		return &i.rights
	case "seriesindex", "seriesnumber", "seriesnum", "seriesno", "nomorseri":
		return &i.indexes
	}
	return nil
}

// escapedChar is how Acrobat writes other characters in the name of a pdfx property.
var escapedChar = regexp.MustCompile(`ↂ[0-9A-Fa-f]{4}`)

// addValues appends the values that are not blank, up to a limit.
func addValues(list *[]string, values ...string) {
	for _, s := range values {
		if len(*list) < maxValues && strings.TrimSpace(s) != "" {
			*list = append(*list, s)
		}
	}
}

// readCustomInfo reads the custom keys of the Info dictionary, in alphabetical
// order. Their values may also be numbers.
func readCustomInfo(pdf *model.Context, d types.Dict) (custom imprint) {
	keys := make([]string, 0, len(d))
	for key := range d {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	for _, key := range keys {
		name, err := types.DecodeName(key)
		if err != nil {
			continue
		}
		list := custom.custom(name)
		if list == nil {
			continue
		}
		o, err := pdf.Dereference(d[key])
		if err != nil {
			continue
		}
		switch o := o.(type) {
		case types.Integer:
			// pdfcpu also returns 0 for a number that is too large.
			if o.Value() == 0 {
				continue
			}
			addValues(list, strconv.Itoa(o.Value()))
		case types.Float:
			addValues(list, strconv.FormatFloat(o.Value(), 'f', -1, 64))
		default:
			addValues(list, textString(o))
		}
	}
	return custom
}

func choosePublisher(places ...imprint) string {
	for _, place := range places {
		for _, s := range place.publishers {
			if s = usableName(s); s != "" && !strings.Contains(s, "://") && !notPublisher.MatchString(s) {
				return s
			}
		}
	}
	return ""
}

var (
	// noName is what programs and people write if they do not know a name.
	noName = regexp.MustCompile(`(?i)^[^\pL\pN]*(s\.\s*n\.?|unknown( publisher| series)?|not specified|undefined|none|null|n/?a|publisher|penerbit|series|seri|tidak (ada|diketahui))?[^\pL\pN]*$`)
	// notPublisher matches programs and accounts, with an optional version. Only the
	// whole name counts: Microsoft Press and Adobe Press are publishers.
	notPublisher = regexp.MustCompile(`(?i)^(microsoft®? ?(office|word|excel|powerpoint|publisher|print to pdf|office (word|user))?( for .*)?|calibre|adobe ?(acrobat|indesign|illustrator|photoshop|pdf library)?( .*\d.*)?` +
		`|libreoffice|openoffice(\.org)?|google docs|wps (office|writer)|canva|quarkxpress|scribus|pandoc|typst|weasyprint|ghostscript|(pdf|xe|lua)?(la)?tex|camscanner` +
		`|anonymous|anonim|(windows |microsoft )?user|pengguna|admin(istrator)?|owner|author|penulis)(®|™)?[ v]*[\d.]*$`)
)

// usableName returns the name of a publisher or series, or "".
func usableName(s string) string {
	s = clean(s, maxName+1)
	if utf8.RuneCountInString(s) > maxName || strings.ContainsRune(s, utf8.RuneError) ||
		!strings.ContainsFunc(s, isAlnum) || noName.MatchString(s) {
		return ""
	}
	return s
}

func chooseYear(xmp, info texts) int {
	for _, list := range [][]string{xmp.prism.dates, xmp.cover, xmp.custom.dates, info.custom.dates} {
		for _, s := range list {
			if year := statedYear(s); year != 0 {
				return year
			}
		}
	}
	return unclearYear(xmp.dc.dates, slices.Concat(xmp.created, info.created), slices.Concat(xmp.changed, info.changed),
		copyrightYear(slices.Concat(xmp.dc.rights, xmp.prism.rights, xmp.custom.rights, info.custom.rights)))
}

// unclearYear returns the year of dc:date. Its meaning is open: "a date associated
// with an event in the life of the resource". For calibre it is the published date,
// for Apache FOP the creation date of the file. So it is only used if
//   - the file says when it was made, all its dates can be read, and dc:date is more
//     than two days (time zones may be missing) from each of them, or
//   - it has no time of day and is of the same year as the copyright.
//
// Several dates of different years are none.
//
// Authors who publish their own books often do so on the day on which they make the
// file; the copyright shows that. A dc:publisher does not: it says who, not when,
// and a template or a later export of an old book has it too.
func unclearYear(dates, created, changed []string, copyrighted int) (year int) {
	var made []time.Time
	known := len(created) > 0
	for _, s := range slices.Concat(created, changed) {
		d, ok := parseDate(s)
		known = known && ok && d.hasDay
		made = append(made, d.time)
	}
	for _, s := range dates {
		d, ok := parseDate(s)
		if !ok {
			continue // a clock can also look like "Sat Jan 10 02:00:00 2026"
		}
		ofFile := func(t time.Time) bool { return d.time.Sub(t).Abs() < 48*time.Hour }
		published := known && (!d.hasDay || !slices.ContainsFunc(made, ofFile))
		y := statedYear(s)
		if !published && (d.hasTime || y != copyrighted) {
			continue
		}
		if year != 0 && year != y {
			return 0
		}
		year = y
	}
	return year
}

var (
	// copyright is a notice with the year next to the sign: "Hak cipta © 2026 Budi".
	copyright = regexp.MustCompile(`(?i)(?:©|\(c\)|\bcopyright\b|\bhak cipta\b)[\s:]*(\d{4})\b`)
	// otherDate matches texts of which the year may be another one: a range with a
	// short or open end, a full date, and what shops and libraries add to a copy.
	otherDate = regexp.MustCompile(`(?i)\d{4}\s*(?:[\p{Pd}−/,]|s\s?[./]\s?d\b\.?|sampai|hingga|to\b|until\b)\s*(?:\d|present|now|sekarang|kini)` +
		`|\d[-/.]\d{1,2}[-/.]\d|\b\d{1,2}\s+\pL+\.?,?\s+\d{4}\b|\b\pL+\.?\s+\d{1,2},?\s+\d{4}\b` +
		`|\blicen[sc]ed\b|\blicen[sc]e\s*(?:to\b|:)|\bdownloaded\b|\bpurchased\b|\bbelongs to\b` +
		`|\bdiunduh\b|\bunduhan\b|\bdilisensikan\b|\blisensi\s*(?:untuk\b|kepada\b|:)|\bdibeli\b`)
	fourDigits = regexp.MustCompile(`\d{4,}`)
)

// maxRights is the length up to which copyright notices are read.
const maxRights = 2000

// copyrightYear returns the year of the copyright, or 0 if the notices have anything
// else that could be a year. In "2019–2026", the last year may just be the current
// one. The result only confirms a dc:date: alone, it can be the year of the original
// of a translation or a reprint.
func copyrightYear(rights []string) (year int) {
	all := clean(strings.Join(rights, " | "), maxRights+1)
	m := copyright.FindStringSubmatch(all)
	if m == nil || utf8.RuneCountInString(all) > maxRights || otherDate.MatchString(all) {
		return 0
	}
	for _, n := range fourDigits.FindAllString(all, -1) {
		if n != m[1] {
			return 0
		}
	}
	return statedYear(m[1])
}

// chooseLanguage returns a BCP 47 tag without a region, or "". Regions come from
// the settings of programs, and "id-ID" would be another language than "id" in the
// catalog. Several languages are none, as for a bilingual book. /Lang is used if
// dc:language is missing or names no language.
//
// "en" is what programs write if nobody chose a language. It is not used if it comes
// from Typst or is only in /Lang.
func chooseLanguage(xmp, info texts, lang string) string {
	found := languageTags(xmp.languages)
	english := !slices.ContainsFunc(slices.Concat(xmp.tools, info.tools), func(s string) bool {
		return strings.HasPrefix(strings.TrimSpace(s), "Typst")
	})
	if len(found) == 0 {
		found, english = languageTags([]string{lang}), false
	}
	if len(found) != 1 || found[0] == "en" && !english {
		return ""
	}
	return found[0]
}

// languageTags returns the different languages in the list.
func languageTags(list []string) (tags []string) {
	for _, s := range list {
		if tag := languageTag(s); tag != "" && !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	return tags
}

// collectiveLanguages are the codes of ISO 639-2 for groups of languages, as in
// internal/enrich.
var collectiveLanguages = strings.Fields(`
	afa alg apa art ath aus bad bai bat ber bh bih bnt btk cai cau cel cmc cpe cpf cpp crp cus day dra fiu gem
	inc ine ira iro kar khi kro map mkh mno mun myn nah nai nic oto paa phi pra roa sai sal sem sgn sio sit sla
	smi son ssa tai tup tut wak wen ypk znd`)

func languageTag(s string) string {
	if s = strings.TrimSpace(s); len(s) > 35 {
		return ""
	}
	tag, err := language.Parse(s)
	if err != nil {
		return ""
	}
	base, script, _ := tag.Raw()
	code := base.String()
	if code == "und" || code == "mul" || code == "zxx" || code == "mis" ||
		len(code) == 3 && code >= "qaa" && code <= "qtz" || // private use
		slices.Contains(collectiveLanguages, code) {
		return ""
	}
	// "id-Latn" is just "id". No script is "Zzzz".
	if usual, _ := language.Make(code).Script(); script == usual || script.String() == "Zzzz" {
		return code
	}
	return code + "-" + script.String()
}

type date struct {
	time            time.Time
	hasDay, hasTime bool
}

// datePattern matches ISO 8601, also without separators, the dates of PDF
// ("D:20190501120000+07'00'") and those of ExifTool ("2019:05:01 12:00:00").
var datePattern = regexp.MustCompile(`^(?:D:)?(\d{4})(?:[-:/.]?(\d\d)(?:[-:/.]?(\d\d)(?:[T ]?(\d\d):?(\d\d)(?::?(\d\d)(?:\.\d+)?)?\s*(?:(Z)(?:00'?00'?)?|([+-]\d\d)[:']?(\d\d)?'?)?)?)?)?$`)

// parseDate reads a date of which at least the year is known.
func parseDate(s string) (date, bool) {
	s = strings.TrimSpace(s)
	if len(s) > 40 {
		return date{}, false
	}
	m := datePattern.FindStringSubmatch(s)
	if m == nil {
		return date{}, false
	}
	number := func(i, missing int) int {
		if m[i] == "" {
			return missing
		}
		n, _ := strconv.Atoi(m[i])
		return n
	}
	year, month, day := number(1, 0), number(2, 1), number(3, 1)
	hour, minute, second := number(4, 0), number(5, 0), number(6, 0)
	if year < minYear || year > maxYear || hour > 24 || minute > 59 || second > 60 {
		return date{}, false
	}
	t := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	if t.Month() != time.Month(month) || t.Day() != day {
		return date{}, false
	}
	offset := time.Duration(number(8, 0))*time.Hour + time.Duration(number(9, 0))*time.Minute
	if strings.HasPrefix(m[8], "-") {
		offset -= 2 * time.Duration(number(9, 0)) * time.Minute
	}
	t = t.Add(time.Duration(hour)*time.Hour + time.Duration(minute)*time.Minute + time.Duration(second)*time.Second - offset)
	return date{t, m[3] != "", m[4] != ""}, true
}

// islamicYear is a year such as "1500 H" or "1500 AH".
var islamicYear = regexp.MustCompile(`(?i)\b(a\.?)?h\b|hij?ri`)

var digits = regexp.MustCompile(`\d+`)

// statedYear returns the year of a date, as written there and not in another time
// zone, or the only year in a short text such as "Mei 2019" or "12/05/2019".
func statedYear(s string) int {
	s = strings.TrimSpace(s)
	if len(s) > 40 {
		return 0
	}
	if _, ok := parseDate(s); ok {
		year, _ := strconv.Atoi(strings.TrimPrefix(s, "D:")[:4])
		return year
	}
	if datePattern.MatchString(s) || islamicYear.MatchString(s) { // no such day, or another calendar
		return 0
	}
	year := 0
	for _, n := range digits.FindAllString(s, -1) {
		switch y, err := strconv.Atoi(n); {
		case err != nil || len(n) > 4 || len(n) == 3:
			return 0
		case len(n) < 4:
		case y < minYear || y > maxYear || year != 0 && year != y:
			return 0
		default:
			year = y
		}
	}
	return year
}

// chooseSeries returns the name of the series and the number of the book in it,
// if known.
func chooseSeries(places ...imprint) (name string, index *float64) {
	for _, place := range places {
		found, n := place.seriesOf()
		switch {
		case found == "":
		case name == "":
			name, index = found, n
		case index == nil && strings.EqualFold(name, found):
			index = n
		}
	}
	return name, index
}

// numbered is a series together with its number: "Seri X #2", "Seri X, #2" or, as
// calibre shows it, "Seri X [2]". A longer number is a year: "Prosiding [2019]".
var numbered = regexp.MustCompile(`^(.*[^\s,;])[\s,;]\s*(?:#\s?(\d{1,3}(?:\.\d+)?)|\[(\d{1,3}(?:\.\d+)?)\])$`)

func (i imprint) seriesOf() (name string, index *float64) {
	for _, s := range i.series {
		if name = usableName(s); name != "" {
			break
		}
	}
	if name == "" {
		return "", nil
	}
	for _, s := range i.indexes {
		if index = parseIndex(s); index != nil {
			return name, index
		}
	}
	if m := numbered.FindStringSubmatch(name); m != nil {
		if short, n := usableName(m[1]), parseIndex(m[2]+m[3]); short != "" && n != nil {
			return short, n
		}
	}
	return name, nil
}

// indexPattern accepts a decimal comma only if it cannot separate thousands.
var indexPattern = regexp.MustCompile(`(?i)^(?:#|(?:no|vol|nomor|volume|jilid|buku|book)\b\.?)?\s*(\d{1,6})(?:\.(\d{0,9})|,(\d{1,2}))?$`)

func parseIndex(s string) *float64 {
	m := indexPattern.FindStringSubmatch(clean(s, 50))
	if m == nil {
		return nil
	}
	n, err := strconv.ParseFloat(m[1]+"."+m[2]+m[3]+"0", 64)
	if err != nil || math.IsInf(n, 0) {
		return nil
	}
	return &n
}
