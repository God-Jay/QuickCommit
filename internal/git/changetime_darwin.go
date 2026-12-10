package git

import (
	"io/fs"
	"syscall"
)

func statusChangeMilli(info fs.FileInfo) int64 {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return st.Ctimespec.Sec*1000 + st.Ctimespec.Nsec/1e6
	}
	return 0
}
