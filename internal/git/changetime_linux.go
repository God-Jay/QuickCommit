package git

import (
	"io/fs"
	"syscall"
)

func statusChangeMilli(info fs.FileInfo) int64 {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return int64(st.Ctim.Sec)*1000 + int64(st.Ctim.Nsec)/1e6
	}
	return 0
}
