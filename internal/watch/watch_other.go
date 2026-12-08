//go:build !darwin

package watch

import (
	"io/fs"
	"os"
	"path/filepath"

	"github.com/fsnotify/fsnotify"
)

// start uses fsnotify, adding every directory of the tree (inotify and
// ReadDirectoryChangesW watch directories, not files). New directories are
// added as they appear.
func start(r *repo, emit func(path string)) (func(), error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	addTree := func(dir string, skipGit bool) {
		filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if err != nil || !d.IsDir() {
				return nil
			}
			name := d.Name()
			if skipGit && (name == ".git" || name == "node_modules") && p != dir {
				return filepath.SkipDir
			}
			if !skipGit && (name == "objects" || name == "logs") {
				return filepath.SkipDir
			}
			w.Add(p)
			return nil
		})
	}
	addTree(r.realRoot, true)
	addTree(r.realGitDir, false)

	go func() {
		for {
			select {
			case ev, ok := <-w.Events:
				if !ok {
					return
				}
				if ev.Has(fsnotify.Create) {
					if info, err := os.Stat(ev.Name); err == nil && info.IsDir() {
						_, inGit := under(r.realGitDir, ev.Name)
						addTree(ev.Name, !inGit)
					}
				}
				emit(ev.Name)
			case _, ok := <-w.Errors:
				if !ok {
					return
				}
			}
		}
	}()
	return func() { w.Close() }, nil
}
