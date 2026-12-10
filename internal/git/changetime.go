package git

import (
	"io/fs"
	"os"
	"path/filepath"
)

// FillChangeTimes sets each change's Time: when the file was last written or
// created on disk (the later of its modification time and its creation time
// on macOS and Windows, or status-change time on Linux). A deleted file has no time of its own; it takes its folder's,
// which changes when an entry is removed (or, if the folder is gone too,
// the nearest folder left), so a deletion is never older than it looks.
func (r *Repo) FillChangeTimes(changes []Change) {
	for i := range changes {
		c := &changes[i]
		if c.Status == StatusDeleted {
			c.Time = r.folderTime(filepath.Dir(filepath.FromSlash(c.Path)))
			continue
		}
		if info, err := os.Lstat(filepath.Join(r.Root, filepath.FromSlash(c.Path))); err == nil {
			c.Time = changeTime(info)
		} else {
			c.Time = r.folderTime(filepath.Dir(filepath.FromSlash(c.Path)))
		}
	}
}

// folderTime is the change time of dir (relative to the root), or of its
// nearest existing parent.
func (r *Repo) folderTime(dir string) int64 {
	for {
		if info, err := os.Lstat(filepath.Join(r.Root, dir)); err == nil {
			return changeTime(info)
		}
		if dir == "." || dir == "" || dir == string(filepath.Separator) {
			return 0
		}
		dir = filepath.Dir(dir)
	}
}

// changeTime is the later of a file's modification time and the platform's
// creation (or status-change) time, in Unix milliseconds. Copies often keep
// the modification time; the creation time catches them.
func changeTime(info fs.FileInfo) int64 {
	return max(info.ModTime().UnixMilli(), statusChangeMilli(info))
}
