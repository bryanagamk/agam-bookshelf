package pdfmeta

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"strings"
)

const (
	nsDC  = "http://purl.org/dc/elements/1.1/"
	nsPDF = "http://ns.adobe.com/pdf/1.3/"
	nsRDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
	nsXML = "http://www.w3.org/XML/1998/namespace"

	nsDCTerms   = "http://purl.org/dc/terms/"
	nsXMP       = "http://ns.adobe.com/xap/1.0/"
	nsXMPRights = "http://ns.adobe.com/xap/1.0/rights/"
	nsPDFX      = "http://ns.adobe.com/pdfx/1.3/"        // custom properties
	nsPRISM     = "http://prismstandard.org/namespaces/" // then "basic/2.0/", "1.2/basic/" and so on
	nsCalibre   = "http://calibre-ebook.com/xmp-namespace"
	nsXMPMM     = "http://ns.adobe.com/xap/1.0/mm/"
	// The number of a series has a namespace of its own.
	nsCalibreIndex = nsCalibre + "-series-index"

	// maxItems bounds the items of one property.
	maxItems = 1000
	// maxDepth bounds the nesting. The decoder remembers all open elements, which
	// takes far more memory than their text. Real XMP has about ten levels.
	maxDepth = 100
)

var errTooDeep = errors.New("XMP is nested too deeply")

// xmpDecoder ends with an error at maxDepth.
type xmpDecoder struct {
	*xml.Decoder
	depth int
}

func (d *xmpDecoder) Token() (xml.Token, error) {
	if d.depth > maxDepth {
		return nil, errTooDeep
	}
	tok, err := d.Decoder.Token()
	switch tok.(type) {
	case xml.StartElement:
		d.depth++
	case xml.EndElement:
		d.depth--
	}
	return tok, err
}

// skip reads up to the end of the current element.
func (d *xmpDecoder) skip() {
	for end := d.depth - 1; d.depth > end; {
		if _, err := d.Token(); err != nil {
			return
		}
	}
}

// parseXMP reads the properties of the first resource that has them. It
// accepts them as elements or attributes and keeps what it found before an
// XML error.
func parseXMP(b []byte) texts {
	// XMP may be UTF-16 or UTF-32; the former is easy to support.
	switch {
	case bytes.HasPrefix(b, []byte("<\x00")):
		b = append([]byte("\xff\xfe"), b...)
	case bytes.HasPrefix(b, []byte("\x00<")):
		b = append([]byte("\xfe\xff"), b...)
	}
	if bytes.HasPrefix(b, []byte("\xfe\xff")) || bytes.HasPrefix(b, []byte("\xff\xfe")) {
		b = []byte(decodeText(b))
	}
	d := &xmpDecoder{Decoder: xml.NewDecoder(bytes.NewReader(b))}
	d.Strict = false
	// Declarations may name an encoding; anything but UTF-8 is rare.
	d.CharsetReader = func(_ string, r io.Reader) (io.Reader, error) { return r, nil }

	var t texts
	var keywords string
	for {
		tok, err := d.Token()
		if err != nil {
			break
		}
		el, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		for _, a := range el.Attr {
			if a.Name.Space == nsPDF && a.Name.Local == "Keywords" && keywords == "" {
				keywords = a.Value
			}
			if list := t.list(a.Name); list != nil {
				addValues(list, a.Value)
			}
		}
		if el.Name.Space == nsXMPMM {
			// The history of the file, and all properties of the pictures in it.
			d.skip()
			continue
		}
		if isSeries(el.Name) {
			name, index := readSeries(d, el)
			addValues(&t.calibre.series, name)
			addValues(&t.calibre.indexes, index)
			continue
		}
		if list := t.list(el.Name); list != nil {
			if isDate(el.Name) {
				addValues(list, readDates(d)...)
			} else {
				addValues(list, readItems(d)...)
			}
			continue
		}
		switch el.Name {
		case xml.Name{Space: nsDC, Local: "title"}:
			setOnce(&t.title, first(readItems(d)))
		case xml.Name{Space: nsDC, Local: "description"}:
			setOnce(&t.subject, first(readItems(d)))
		case xml.Name{Space: nsDC, Local: "creator"}:
			if items := readItems(d); len(t.authors) == 0 {
				for _, item := range items {
					t.authors = append(t.authors, splitAuthors(item)...)
				}
			}
		case xml.Name{Space: nsDC, Local: "subject"}:
			if items := readItems(d); len(t.keywords) == 0 {
				for _, item := range items {
					t.keywords = append(t.keywords, splitKeywords(item)...)
				}
			}
		case xml.Name{Space: nsPDF, Local: "Keywords"}:
			setOnce(&keywords, first(readItems(d)))
		}
	}
	if len(t.keywords) == 0 {
		t.keywords = splitKeywords(keywords)
	}
	return t
}

// list returns where the values of a property that imprint.go uses go, or nil.
func (t *texts) list(n xml.Name) *[]string {
	switch n {
	case xml.Name{Space: nsDC, Local: "publisher"}, xml.Name{Space: nsDCTerms, Local: "publisher"}:
		return &t.dc.publishers
	case xml.Name{Space: nsDCTerms, Local: "issued"}: // as clear as prism:publicationDate
		return &t.prism.dates
	case xml.Name{Space: nsDC, Local: "date"}:
		return &t.dc.dates
	case xml.Name{Space: nsDC, Local: "rights"}, xml.Name{Space: nsXMPRights, Local: "UsageTerms"}:
		return &t.dc.rights
	case xml.Name{Space: nsDC, Local: "language"}:
		return &t.languages
	case xml.Name{Space: nsXMP, Local: "CreatorTool"}:
		return &t.tools
	case xml.Name{Space: nsXMP, Local: "CreateDate"}:
		return &t.created
	case xml.Name{Space: nsXMP, Local: "ModifyDate"}, xml.Name{Space: nsXMP, Local: "MetadataDate"}:
		return &t.changed
	case xml.Name{Space: nsCalibre, Local: "series"}: // as an attribute
		return &t.calibre.series
	}
	switch {
	case isIndex(n):
		return &t.calibre.indexes
	case n.Space == nsPDFX:
		return t.custom.custom(n.Local)
	case strings.HasPrefix(n.Space, nsPRISM):
		switch n.Local {
		case "publicationDate":
			return &t.prism.dates
		case "coverDate":
			return &t.cover
		case "copyright":
			return &t.prism.rights
		case "seriesTitle":
			return &t.prism.series
		case "seriesNumber":
			return &t.prism.indexes
		}
	}
	return nil
}

func isSeries(n xml.Name) bool { return n == xml.Name{Space: nsCalibre, Local: "series"} }

// isIndex also accepts the number in the main namespace of calibre.
func isIndex(n xml.Name) bool {
	return n.Local == "series_index" && (n.Space == nsCalibreIndex || n.Space == nsCalibre)
}

func isDate(n xml.Name) bool {
	return n.Local == "date" || n.Local == "issued" || strings.HasSuffix(n.Local, "Date")
}

// readSeries reads calibre:series up to its end: the name in rdf:value, or else
// its own text, and the number in series_index. Each may be an attribute too.
func readSeries(d *xmpDecoder, el xml.StartElement) (name, index string) {
	isValue := func(n xml.Name) bool { return n == xml.Name{Space: nsRDF, Local: "value"} }
	attributes := func(el xml.StartElement) {
		for _, a := range el.Attr {
			if isValue(a.Name) {
				setOnce(&name, a.Value)
			} else if isIndex(a.Name) {
				setOnce(&index, a.Value)
			}
		}
	}
	attributes(el)
	var own strings.Builder
	for depth := 1; depth > 0; {
		tok, err := d.Token()
		if err != nil {
			break
		}
		switch tok := tok.(type) {
		case xml.StartElement:
			attributes(tok)
			switch {
			case isValue(tok.Name):
				setOnce(&name, first(readItems(d)))
			case isIndex(tok.Name):
				setOnce(&index, first(readItems(d)))
			default:
				depth++
			}
		case xml.EndElement:
			depth--
		case xml.CharData:
			own.Write(tok)
		}
	}
	setOnce(&name, own.String())
	return name, index
}

// readDates reads up to the end of the current element and returns each piece of
// text in it. In PRISM 3.0, a date is a structure with a platform next to it.
func readDates(d *xmpDecoder) (dates []string) {
	for depth := 1; depth > 0; {
		tok, err := d.Token()
		if err != nil {
			break
		}
		switch tok := tok.(type) {
		case xml.StartElement:
			depth++
			for _, a := range tok.Attr {
				if a.Name.Local == "date" {
					addValues(&dates, a.Value)
				}
			}
		case xml.EndElement:
			depth--
		case xml.CharData:
			addValues(&dates, string(tok))
		}
	}
	return dates
}

func setOnce(s *string, value string) {
	if strings.TrimSpace(*s) == "" {
		*s = value
	}
}

func first(items []string) string {
	if len(items) == 0 {
		return ""
	}
	return items[0]
}

// readItems reads up to the end of the current element and returns the texts
// of its non-empty rdf:li elements, the default language first, or its own text if there
// are none.
func readItems(d *xmpDecoder) []string {
	var items []string
	var own, item strings.Builder
	isDefault, inItem := false, 0
	for depth := 1; depth > 0; {
		tok, err := d.Token()
		if err != nil {
			break
		}
		switch tok := tok.(type) {
		case xml.StartElement:
			depth++
			if inItem == 0 && tok.Name == (xml.Name{Space: nsRDF, Local: "li"}) {
				inItem, isDefault = depth, false
				item.Reset()
				for _, a := range tok.Attr {
					if (a.Name.Space == nsXML || a.Name.Space == "xml") && a.Name.Local == "lang" {
						isDefault = a.Value == "x-default"
					}
				}
			}
		case xml.EndElement:
			if depth == inItem {
				inItem = 0
				if clean(item.String(), 1) == "" || len(items) >= maxItems {
					// Not even as the default language.
				} else if isDefault {
					items = append([]string{item.String()}, items...)
				} else {
					items = append(items, item.String())
				}
			}
			depth--
		case xml.CharData:
			if inItem > 0 {
				item.Write(tok)
			} else {
				own.Write(tok)
			}
		}
	}
	if len(items) == 0 {
		return []string{own.String()}
	}
	return items
}
