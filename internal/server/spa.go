package server

import (
	"bytes"
	_ "embed"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

// staticExts are extensions of static files. A missing path with one of these
// extensions returns 404 instead of index.html, so a missing asset is never
// answered with HTML. Other dotted paths (e.g. /admin/users/a@b.com) are
// client-side routes and fall back to index.html.
var staticExts = map[string]bool{
	".js": true, ".mjs": true, ".cjs": true, ".css": true, ".map": true,
	".json": true, ".webmanifest": true, ".wasm": true, ".txt": true, ".xml": true,
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".svg": true,
	".ico": true, ".webp": true, ".avif": true, ".bmp": true,
	".woff": true, ".woff2": true, ".ttf": true, ".otf": true, ".eot": true,
	".pdf": true, ".bcmap": true, ".pfb": true,
	".gz": true, ".br": true, // the precompressed copies have no URL of their own
}

// serviceWorkerPath is fixed: browsers that have the service worker look there for
// the next one, also the one that removes it.
const serviceWorkerPath = "sw.js"

//go:embed sw_off.js
var serviceWorkerOff []byte

// spaHandler serves static files from fsys and falls back to index.html for
// any path that is not a file (client-side routes such as /books/42).
// Missing files under assets/ or with a static extension return 404.
//
// Text files are sent compressed when the build made compressed copies of them
// (see static.go). This is only for the public files of the SPA: API answers are
// never compressed, because they hold session data (BREACH).
//
// With workerOff the service worker is answered with one that removes itself.
func spaHandler(fsys fs.FS, workerOff bool) http.Handler {
	files := indexStatic(fsys)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}

		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if workerOff && name == serviceWorkerPath {
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("Content-Type", compressible[".js"])
			http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(serviceWorkerOff))
			return
		}
		file, ok := files[name]
		switch {
		case ok && strings.HasPrefix(name, "assets/"):
			// Vite emits content-hashed file names under assets/.
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		case ok && name != "index.html":
			// The service worker and the manifest must never be older than the server.
			w.Header().Set("Cache-Control", "no-cache")
		case strings.HasPrefix(name, "assets/") || staticExts[strings.ToLower(path.Ext(name))]:
			http.NotFound(w, r)
			return
		default:
			name = "index.html"
			if file, ok = files[name]; !ok {
				http.Error(w, "index.html not found", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Cache-Control", "no-cache")
		}
		serveStatic(w, r, fsys, name, file)
	})
}

func serveStatic(w http.ResponseWriter, r *http.Request, fsys fs.FS, name string, file staticFile) {
	v := file.identity
	h := w.Header()
	if len(file.compressed) > 0 {
		h.Add("Vary", "Accept-Encoding") // also on uncompressed and 304 answers
		v = file.negotiate(r.Header.Values("Accept-Encoding"))
	}
	f, err := fsys.Open(v.path)
	if err != nil {
		http.Error(w, "file not readable", http.StatusInternalServerError)
		return
	}
	defer func() { _ = f.Close() }()
	content, ok := f.(io.ReadSeeker) // true for embed.FS, os.DirFS and fstest.MapFS
	if !ok {
		http.Error(w, "file not readable", http.StatusInternalServerError)
		return
	}
	if ct := compressible[strings.ToLower(path.Ext(name))]; ct != "" {
		h.Set("Content-Type", ct) // of the original, never sniffed from compressed bytes
	}
	h.Set("ETag", v.etag)
	if v.encoding != "" {
		h.Set("Content-Encoding", v.encoding)
		w = &sizedWriter{ResponseWriter: w, size: v.size}
	}
	// No modification time: embedded files have none, the ETag does the work.
	http.ServeContent(w, r, name, time.Time{}, content)
}
