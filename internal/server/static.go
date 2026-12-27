package server

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// compressible maps the extensions that web/scripts/precompress.ts compresses to
// their Content-Type. It is fixed here because the system MIME table differs
// between machines.
var compressible = map[string]string{
	".html": "text/html; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".mjs":  "text/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".svg":  "image/svg+xml",
	".json": "application/json",
	// Without an entry it would be sniffed as text/plain.
	".webmanifest": "application/manifest+json",
	".wasm":        "application/wasm",
}

// encodings lists the precompressed copies, best first: "app.js.br" is app.js in
// brotli.
var encodings = []struct{ name, suffix string }{{"br", ".br"}, {"gzip", ".gz"}}

// variant is one representation of a file: the original or a compressed copy.
type variant struct {
	encoding string // "" for the original
	path     string // in the fs.FS
	size     int
	etag     string
}

type staticFile struct {
	identity   variant
	compressed []variant // in the order of encodings; empty in dev and test builds
}

// indexStatic lists the files of fsys by name, with their compressed copies. The
// copies themselves are not listed, so they cannot be requested as files.
func indexStatic(fsys fs.FS) map[string]staticFile {
	all := map[string]variant{}
	// Unreadable entries are left out and so answer 404 (500 for index.html).
	_ = fs.WalkDir(fsys, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if data, err := fs.ReadFile(fsys, name); err == nil {
			sum := sha256.Sum256(data)
			all[name] = variant{path: name, size: len(data), etag: `"` + hex.EncodeToString(sum[:16]) + `"`}
		}
		return nil
	})

	files := map[string]staticFile{}
	for name, v := range all {
		if isCopy(all, name) {
			continue
		}
		file := staticFile{identity: v}
		if compressible[strings.ToLower(path.Ext(name))] != "" {
			for _, enc := range encodings {
				if c, ok := all[name+enc.suffix]; ok {
					c.encoding = enc.name
					file.compressed = append(file.compressed, c)
				}
			}
		}
		files[name] = file
	}
	return files
}

func isCopy(all map[string]variant, name string) bool {
	for _, enc := range encodings {
		if original, ok := strings.CutSuffix(name, enc.suffix); ok {
			if _, ok := all[original]; ok {
				return true
			}
		}
	}
	return false
}

// negotiate picks the representation for the Accept-Encoding header lines
// (RFC 9110 §12.5.3): the highest q wins, then brotli before gzip before the
// original. The original is also the answer when nothing acceptable is left; the
// RFC allows that, and it is more useful than a 406.
func (f staticFile) negotiate(header []string) variant {
	accepted := parseAcceptEncoding(header)
	best, bestQ := f.identity, 0.0
	for _, v := range f.compressed {
		q, ok := accepted[v.encoding]
		if !ok {
			q = accepted["*"]
		}
		if q > bestQ {
			best, bestQ = v, q
		}
	}
	// Without an explicit weight the original is only a fallback, as in
	// "gzip;q=0.5".
	if accepted["identity"] > bestQ {
		return f.identity
	}
	return best
}

// parseAcceptEncoding returns the weight of every listed coding. A coding with an
// invalid weight counts as not acceptable.
func parseAcceptEncoding(header []string) map[string]float64 {
	accepted := map[string]float64{}
	for item := range strings.SplitSeq(strings.Join(header, ","), ",") {
		coding, params, _ := strings.Cut(item, ";")
		coding = strings.ToLower(strings.TrimSpace(coding))
		if coding == "" {
			continue
		}
		if coding == "x-gzip" { // same coding, RFC 9110 §8.4.1.3
			coding = "gzip"
		}
		q := 1.0
		if params = strings.TrimSpace(params); params != "" {
			q = 0
			key, value, _ := strings.Cut(params, "=")
			if strings.EqualFold(strings.TrimSpace(key), "q") {
				if n, err := strconv.ParseFloat(strings.TrimSpace(value), 64); err == nil && n >= 0 && n <= 1 {
					q = n
				}
			}
		}
		accepted[coding] = q
	}
	return accepted
}

// sizedWriter adds the Content-Length that http.ServeContent leaves out of a full
// answer with a Content-Encoding. It is set here and not before ServeContent,
// because an answer without the body (412) must not carry it.
type sizedWriter struct {
	http.ResponseWriter
	size int
}

func (w *sizedWriter) WriteHeader(code int) {
	if code == http.StatusOK {
		w.Header().Set("Content-Length", strconv.Itoa(w.size))
	}
	w.ResponseWriter.WriteHeader(code)
}
