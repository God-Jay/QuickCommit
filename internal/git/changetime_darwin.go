package git

import (
	"io/fs"
	"syscall"
)

// The creation (birth) time, not the status-change time: a copy made by the
// Finder gets a new one, while permission, ownership and extended-attribute
// changes (which sync tools, backups and Spotlight make to whole trees) leave
// it alone.
func statusChangeMilli(info fs.FileInfo) int64 {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return st.Birthtimespec.Sec*1000 + st.Birthtimespec.Nsec/1e6
	}
	return 0
}
