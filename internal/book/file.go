package book

import (
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/auth"
	"github.com/bryanagamk/agam-bookshelf/internal/catalog"
	"github.com/bryanagamk/agam-bookshelf/internal/httpx"
	"github.com/bryanagamk/agam-bookshelf/internal/storage"
	"github.com/bryanagamk/agam-bookshelf/internal/textline"
)

// coverCacheControl lets the browser reuse the redirect to a cover for a shorter
// time than the presigned URL in it works (storage.DefaultPresignTTL).
const coverCacheControl = "private, max-age=600"

// file redirects to the PDF. The web reader calls it for every range that it
// reads, so it makes only one small query and has no rate limit.
func (h *handlers) file(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	disposition := "inline"
	if q := r.URL.Query(); q.Has("disposition") {
		disposition = q.Get("disposition")
	}
	if disposition != "inline" && disposition != "attachment" {
		h.writeError(w, r, invalidFields{"disposition": "harus inline atau attachment"})
		return
	}
	user, _ := auth.CurrentUser(r.Context()) // checked by RequireRole
	var key, title string
	var allowed bool
	if err := h.DB.Read().QueryRowContext(r.Context(), "SELECT storage_key, title, download_allowed FROM books b WHERE b.id = ? AND "+access.Visible(access.Viewer(user.ID), "b.id"), id).Scan(&key, &title, &allowed); err != nil {
		h.writeError(w, r, err)
		return
	}
	if !allowed && !user.IsAdmin() && (disposition == "attachment" || opensAsPage(r)) {
		httpx.WriteError(w, http.StatusForbidden, "forbidden", "Buku ini hanya bisa dibaca di aplikasi. Unduhannya belum diizinkan admin.")
		return
	}
	h.redirect(w, r, key, contentDisposition(disposition, title, id))
}

// opensAsPage reports whether the browser shows the response itself, in its PDF
// viewer that can save the file. The web reader fetches it instead. Whoever may
// read a book can still get its file by other means: this only closes the easy way.
func opensAsPage(r *http.Request) bool {
	dest := r.Header.Get("Sec-Fetch-Dest")
	return dest != "" && dest != "empty"
}

// cover redirects to the cover image.
func (h *handlers) cover(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store") // also for "no cover yet"
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	user, _ := auth.CurrentUser(r.Context()) // checked by RequireRole
	var key string
	var private bool
	if err := h.DB.Read().QueryRowContext(r.Context(), "SELECT coalesce(cover_key, ''), is_private FROM books b WHERE b.id = ? AND "+access.Visible(access.Viewer(user.ID), "b.id"), id).Scan(&key, &private); err != nil {
		h.writeError(w, r, err)
		return
	}
	current := catalog.CoverURL(id, key)
	if current == nil {
		httpx.WriteError(w, http.StatusNotFound, "not_found", "Buku ini tidak punya cover.")
		return
	}
	// Under any other URL than that of this very cover, the browser would go on
	// using the redirect after the cover is replaced and its object deleted. That of
	// a private book must not stay in a browser that somebody else uses next.
	if v := r.URL.Query().Get("v"); !private && strings.HasSuffix(*current, "?v="+v) {
		w.Header().Set("Cache-Control", coverCacheControl)
	}
	h.redirect(w, r, key, "")
}

// redirect answers with a presigned URL. It gives access to the object without a
// login, so it must not be logged or stored in shared caches.
func (h *handlers) redirect(w http.ResponseWriter, r *http.Request, key, contentDisposition string) {
	p, err := h.Storage.PresignGet(r.Context(), key, storage.GetOptions{TTL: storage.DefaultPresignTTL, ContentDisposition: contentDisposition})
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteInternalError(w, r, h.Logger, err)
		return
	}
	w.Header().Set("Location", p.URL)
	w.WriteHeader(http.StatusFound)
}

// contentDisposition is the header for a download of the book (RFC 6266). The
// name in filename is ASCII; if that is not the whole truth, filename* has the
// real one, which all current browsers prefer.
func contentDisposition(disposition, title string, id int64) string {
	fallback := "buku-" + strconv.FormatInt(id, 10)
	name := safeFilename(title)
	if name == "" {
		name = fallback
	}
	ascii := asciiFilename(name)
	if ascii == name {
		return fmt.Sprintf(`%s; filename="%s.pdf"`, disposition, name)
	}
	if !strings.ContainsFunc(ascii, isAlnum) {
		ascii = fallback
	}
	if reservedName.MatchString(ascii) { // such as "Cön" without its accent
		ascii = "_" + ascii
	}
	return fmt.Sprintf(`%s; filename="%s.pdf"; filename*=UTF-8''%s`, disposition, ascii, extValue(name+".pdf"))
}

// maxFilenameBytes leaves room for ".pdf" and what browsers append, such as
// " (1).crdownload", within the 255 bytes that file systems allow.
const maxFilenameBytes = 200

// reservedName is a device on Windows, whatever the extension.
var reservedName = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)`)

// safeFilename turns a title into a file name without extension that is allowed
// on all systems. It is empty if nothing visible is left.
func safeFilename(title string) string {
	s := strings.Map(func(r rune) rune {
		switch {
		case r == '\u200c' || r == '\u200d': // needed by some scripts and emoji
			return r
		case strings.ContainsRune(`/\:*?"<>|`, r) || unicode.IsControl(r) || unicode.IsSpace(r) || r == utf8.RuneError:
			return ' '
		case unicode.In(r, unicode.Cf, unicode.Co): // such as marks that reverse the text
			return -1
		}
		return r
	}, title)
	s = strings.Join(strings.Fields(s), " ")
	if n := len(s) - len(".pdf"); n > 0 && strings.EqualFold(s[n:], ".pdf") {
		s = s[:n]
	}
	if len(s) > maxFilenameBytes {
		cut := maxFilenameBytes
		// Neither within a character nor between a letter and its accents.
		for cut > 0 {
			if r, _ := utf8.DecodeRuneInString(s[cut:]); utf8.RuneStart(s[cut]) && !unicode.Is(unicode.M, r) {
				break
			}
			cut--
		}
		s = s[:cut]
	}
	// Leading dots hide a file on Unix, trailing ones are dropped by Windows.
	s = strings.Trim(s, ". \u200c\u200d")
	if !strings.ContainsFunc(s, textline.Visible) {
		return ""
	}
	if reservedName.MatchString(s) {
		s = "_" + s
	}
	return s
}

// asciiFilename drops accents and replaces other characters. Some browsers
// decode "%41" in filename, so there is no percent sign either.
func asciiFilename(name string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case unicode.Is(unicode.M, r):
			return -1
		case r > unicode.MaxASCII || r == '%':
			return '_'
		}
		return r
	}, norm.NFD.String(name))
}

func isAlnum(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

// extValue encodes the value of filename* (RFC 8187).
func extValue(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		if c < utf8.RuneSelf && (isAlnum(rune(c)) || strings.IndexByte("!#$&+-.^_`|~", c) >= 0) {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}
