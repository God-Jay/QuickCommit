package git

import (
	"io/fs"
	"syscall"
)

// Windows has no status-change time; a copied file's creation time is new.
func statusChangeMilli(info fs.FileInfo) int64 {
	if d, ok := info.Sys().(*syscall.Win32FileAttributeData); ok {
		return d.CreationTime.Nanoseconds() / 1e6
	}
	return 0
}
