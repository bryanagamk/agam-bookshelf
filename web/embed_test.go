package web

import (
	"io/fs"
	"testing"
)

func TestFSHasIndex(t *testing.T) {
	fsys, built := FS()
	if _, err := fs.Stat(fsys, "index.html"); err != nil {
		t.Fatalf("index.html missing (built=%v): %v", built, err)
	}
}
