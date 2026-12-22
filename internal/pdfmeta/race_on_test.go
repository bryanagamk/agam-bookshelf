//go:build race

package pdfmeta

const (
	bigFileSize   = 100_000_000
	bigElements   = 10_000
	memoryLimitMB = 120
)
