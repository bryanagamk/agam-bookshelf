//go:build !race

package pdfmeta

const (
	bigFileSize   = 200_000_000
	bigElements   = 70_000
	memoryLimitMB = 80
)
