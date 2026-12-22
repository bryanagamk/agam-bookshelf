// Package web embeds the compiled single-page app into the Go binary.
//
// Layout:
//
//	web/dist/.gitkeep   committed; keeps `go:embed all:dist` valid on a fresh clone
//	web/dist/app/       Vite build output (gitignored), produced by `pnpm build`
//	web/fallback/       committed placeholder page served when dist/app is missing
//
// Vite writes to dist/app instead of dist so that `vite build` (which empties
// its outDir) never deletes the committed .gitkeep. This lets `go build ./...`
// and `go test ./...` work before the SPA has ever been built.
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist fallback
var files embed.FS

// FS returns the SPA file system rooted at the directory that contains
// index.html. It returns the built app when present and otherwise the
// fallback placeholder. Built reports which one was chosen.
func FS() (fsys fs.FS, built bool) {
	if _, err := fs.Stat(files, "dist/app/index.html"); err == nil {
		sub, err := fs.Sub(files, "dist/app")
		if err == nil {
			return sub, true
		}
	}
	sub, err := fs.Sub(files, "fallback")
	if err != nil {
		// Unreachable: "fallback" is embedded at compile time.
		panic(err)
	}
	return sub, false
}
