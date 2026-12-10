//go:build !darwin && !linux && !windows

package git

import "io/fs"

func statusChangeMilli(fs.FileInfo) int64 { return 0 }
