// Package mdcodec converts annotations to and from the Markdown export format
// v1 (PRD §4.1). The normative rules are in testdata/annotations/README.md.
//
// It is a pure package: no database, no HTTP. Checks that need the target book
// or the importer's data (sha_mismatch, page_out_of_range, duplicate) belong to
// the import service (AB-023); their Reason constants are defined here so that
// the whole vocabulary lives in one place.
//
// Decode(Encode(x)) returns x with its text normalised by NormalizeText (quotes
// and notes) and NormalizeLabel (bookmark labels), with two limits: an
// annotation whose note has an unsafe link (see HasUnsafeLink) is exported but
// rejected on import, and so is an export larger than MaxBytes.
package mdcodec

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
)

const (
	// FormatVersion is the only supported value of `agam_annotations`.
	FormatVersion = 1
	// MaxBytes is the largest file Decode accepts.
	MaxBytes = 5 << 20

	// maxFrontMatterBytes limits the front-matter from the opening "---" up to and
	// including the closing one. A YAML tree takes over 100 times the size of its
	// source, so 5 MB of front-matter would need about 1 GB of memory.
	maxFrontMatterBytes = 64 << 10
	// maxMetaChars is where Encode cuts off the title and the display name, which
	// are informational. The API allows 500 and 50. Escaping takes at most 6 bytes
	// per character, so the front-matter always stays far below its limit.
	maxMetaChars = 1000

	maxTextChars    = 10_000 // quote and note body
	maxLabelChars   = 200
	maxRects        = 200
	maxPreviewChars = 120
	rectTolerance   = 1e-6
)

// Colors are the valid highlight colours.
var Colors = []string{"yellow", "green", "blue", "red"}

// Kind names an annotation type as in the API (ImportItemKind).
type Kind string

// Annotation kinds. In the file a page note is written as `agam:note`.
const (
	KindHighlight Kind = "highlight"
	KindPageNote  Kind = "page_note"
	KindBookmark  Kind = "bookmark"
)

// Rect is [x, y, w, h], normalised to the page size (0–1).
type Rect [4]float64

// Annotation is a Highlight, a PageNote or a Bookmark.
type Annotation interface {
	Kind() Kind
	PageNumber() int
	// text is the main content: quote, note body or label.
	text() string
}

// Highlight is a text highlight with its optional note.
type Highlight struct {
	Page  int
	Color string
	Rects []Rect
	Quote string
	Note  string // "" = no note
}

// PageNote is a note that is not attached to a highlight.
type PageNote struct {
	Page int
	Body string
}

// Bookmark marks a page; Label may be empty.
type Bookmark struct {
	Page  int
	Label string
}

// Kind implements Annotation.
func (Highlight) Kind() Kind { return KindHighlight }

// Kind implements Annotation.
func (PageNote) Kind() Kind { return KindPageNote }

// Kind implements Annotation.
func (Bookmark) Kind() Kind { return KindBookmark }

// PageNumber implements Annotation.
func (h Highlight) PageNumber() int { return h.Page }

// PageNumber implements Annotation.
func (n PageNote) PageNumber() int { return n.Page }

// PageNumber implements Annotation.
func (b Bookmark) PageNumber() int { return b.Page }

func (h Highlight) text() string { return h.Quote }
func (n PageNote) text() string  { return n.Body }
func (b Bookmark) text() string  { return b.Label }

// Header is the front-matter. The strings other than BookSHA256 are untrusted,
// informational plain text; they are "" when missing.
type Header struct {
	FormatVersion int
	BookSHA256    string
	BookTitle     string
	ExportedBy    string
	ExportedAt    string
}

// Item is a valid annotation found in a file.
type Item struct {
	Line       int // 1-based line of the agam:* comment
	Annotation Annotation
}

// Preview is the API's ImportItem.preview; "" stands for null.
func (i Item) Preview() string { return preview(i.Annotation.text()) }

// ItemError is an annotation that failed validation.
type ItemError struct {
	Line    int
	Kind    Kind // "" (API: null) if the comment kind is unknown
	Page    int  // 0 (API: null) if the comment has no valid page
	Reason  Reason
	Message string // Indonesian, for the user
	Preview string // "" stands for null
}

func (e *ItemError) Error() string {
	return fmt.Sprintf("line %d: %s: %s", e.Line, e.Reason, e.Message)
}

// Reason is a machine-readable cause (API: ImportItemReason).
type Reason string

// Reasons in the order of the checks. The last two are never returned by Decode.
const (
	ReasonMalformedComment Reason = "malformed_comment"
	ReasonUnknownKind      Reason = "unknown_kind"
	ReasonMalformedJSON    Reason = "malformed_json"
	ReasonInvalidPage      Reason = "invalid_page"
	ReasonInvalidColor     Reason = "invalid_color"
	ReasonInvalidRects     Reason = "invalid_rects"
	ReasonMissingQuote     Reason = "missing_quote"
	ReasonEmptyBody        Reason = "empty_body"
	ReasonUnsafeContent    Reason = "unsafe_content"
	ReasonContentTooLong   Reason = "content_too_long"
	ReasonPageOutOfRange   Reason = "page_out_of_range"
	ReasonDuplicate        Reason = "duplicate"
)

// FileError rejects a whole file. Use errors.Is with ErrTooLarge,
// ErrInvalidFormat or ErrUnsupportedVersion, and errors.As for the details.
type FileError struct {
	Code    string // API error code
	Message string // Indonesian, for the user
	Line    int    // ErrInvalidFormat: 1-based line, 0 if unknown
	Found   int    // ErrUnsupportedVersion: the version in the file
	Detail  string // English, for logs; may quote the file
}

func (e *FileError) Error() string {
	if e.Detail == "" {
		return e.Code
	}
	return e.Code + ": " + e.Detail
}

// Is reports whether target is a FileError with the same code.
func (e *FileError) Is(target error) bool {
	t, ok := target.(*FileError)
	return ok && t.Code == e.Code
}

// File-level errors.
var (
	ErrTooLarge           = &FileError{Code: "payload_too_large", Message: "Ukuran file melebihi batas 5 MB."}
	ErrInvalidFormat      = &FileError{Code: "invalid_format", Message: "File bukan export anotasi Agam Bookshelf yang valid."}
	ErrUnsupportedVersion = &FileError{Code: "unsupported_format_version", Message: "Versi format anotasi tidak didukung."}
)

// NormalizeText returns a quote or note body as it comes back from an import:
// surrounding whitespace is trimmed, CRLF becomes LF and invalid UTF-8 becomes
// U+FFFD. The database may hold text that is not normalised, so the merge step
// must compare normalised values.
func NormalizeText(s string) string {
	return strings.TrimSpace(crlfToLF(strings.ToValidUTF8(s, "\uFFFD")))
}

// crlfToLF removes every "\r" that directly precedes a "\n" (or another such "\r").
func crlfToLF(s string) string {
	if !strings.Contains(s, "\r\n") {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for {
		line, rest, more := strings.Cut(s, "\n")
		if !more {
			b.WriteString(line)
			return b.String()
		}
		b.WriteString(strings.TrimRight(line, "\r"))
		b.WriteByte('\n')
		s = rest
	}
}

var newlinesToSpaces = strings.NewReplacer("\r\n", " ", "\n", " ", "\r", " ")

// NormalizeLabel is NormalizeText for bookmark labels, which are a single line:
// every line break becomes one space.
func NormalizeLabel(s string) string {
	return strings.TrimSpace(newlinesToSpaces.Replace(strings.ToValidUTF8(s, "\uFFFD")))
}

// HasUnsafeLink reports whether s contains a Markdown link or image whose
// destination is not http:, https:, mailto: or a #fragment. The API must reject
// note bodies for which it is true (see NoteBody in the OpenAPI spec); that
// makes every stored note importable.
func HasUnsafeLink(s string) bool {
	lastParen := strings.LastIndexByte(s, ')')
	for i := 0; ; {
		n := strings.Index(s[i:], "](")
		if n < 0 || i+n+2 > lastParen {
			return false // no more links, or never closed
		}
		i += n + 2
		dest := strings.TrimPrefix(strings.TrimLeftFunc(s[i:], unicode.IsSpace), "<")
		if !slices.ContainsFunc([]string{"http:", "https:", "mailto:", "#"}, func(p string) bool {
			return len(dest) >= len(p) && strings.EqualFold(dest[:len(p)], p)
		}) {
			return true
		}
	}
}

// preview returns the first maxPreviewChars characters of s with runs of
// whitespace collapsed. It stops there, because s can be as long as the file.
func preview(s string) string {
	var b strings.Builder
	n := 0
	for word := range strings.FieldsSeq(s) {
		if n > 0 {
			word = " " + word
		}
		for _, r := range word {
			if n == maxPreviewChars {
				return b.String() + "…"
			}
			b.WriteRune(r)
			n++
		}
	}
	return b.String()
}
