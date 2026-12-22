package pdfmeta

import (
	"bytes"
	"encoding/xml"
	"io"
	"strings"
)

const (
	nsDC  = "http://purl.org/dc/elements/1.1/"
	nsPDF = "http://ns.adobe.com/pdf/1.3/"
	nsRDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
	nsXML = "http://www.w3.org/XML/1998/namespace"
)

// parseXMP reads the properties of the first resource that has them. It
// accepts them as elements or attributes and keeps what it found before an
// XML error.
func parseXMP(b []byte) texts {
	// XMP may be UTF-16 or UTF-32; the former is easy to support.
	if bytes.HasPrefix(b, []byte("\xfe\xff")) || bytes.HasPrefix(b, []byte("\xff\xfe")) {
		b = []byte(decodeText(b))
	}
	d := xml.NewDecoder(bytes.NewReader(b))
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
func readItems(d *xml.Decoder) []string {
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
				if clean(item.String(), 1) == "" {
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
