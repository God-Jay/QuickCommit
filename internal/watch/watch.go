// Package watch reports when a repository's working tree or git state
// changes, so the UI can refresh without polling.
package watch

import (
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Quiet is how long a repository must be still before a change is reported;
// MaxWait caps the delay while changes keep coming (an agent writing many files).
var (
	Quiet   = 200 * time.Millisecond
	MaxWait = time.Second
)

// Watcher watches any number of repositories and calls onChange(root),
// debounced, from its own goroutine.
type Watcher struct {
	onChange func(root string)

	mu    sync.Mutex
	repos map[string]*repo
}

type repo struct {
	root, gitDir         string // as given
	realRoot, realGitDir string // symlinks resolved, to match event paths
	stop                 func()

	mu    sync.Mutex
	timer *time.Timer
	first time.Time
}

func New(onChange func(root string)) *Watcher {
	return &Watcher{onChange: onChange, repos: map[string]*repo{}}
}

// Watch starts watching a repository. Watching one twice is a no-op.
func (w *Watcher) Watch(root, gitDir string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if _, ok := w.repos[root]; ok {
		return nil
	}
	r := &repo{root: root, gitDir: gitDir, realRoot: realPath(root), realGitDir: realPath(gitDir)}
	stop, err := start(r, func(path string) { w.event(r, path) })
	if err != nil {
		return err
	}
	r.stop = stop
	w.repos[root] = r
	return nil
}

// Unwatch stops watching a repository.
func (w *Watcher) Unwatch(root string) {
	w.mu.Lock()
	r, ok := w.repos[root]
	delete(w.repos, root)
	w.mu.Unlock()
	if ok {
		r.stop()
		r.mu.Lock()
		if r.timer != nil {
			r.timer.Stop()
		}
		r.mu.Unlock()
	}
}

// Close stops everything.
func (w *Watcher) Close() {
	w.mu.Lock()
	roots := make([]string, 0, len(w.repos))
	for root := range w.repos {
		roots = append(roots, root)
	}
	w.mu.Unlock()
	for _, root := range roots {
		w.Unwatch(root)
	}
}

func (w *Watcher) event(r *repo, path string) {
	if !r.relevant(path) {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	if r.timer == nil {
		r.first = now
		r.timer = time.AfterFunc(Quiet, func() { w.fire(r) })
		return
	}
	// Keep pushing the deadline back while events arrive, up to MaxWait.
	wait := Quiet
	if left := MaxWait - now.Sub(r.first); left < wait {
		wait = max(left, 0)
	}
	r.timer.Reset(wait)
}

func (w *Watcher) fire(r *repo) {
	r.mu.Lock()
	r.timer = nil
	r.mu.Unlock()
	w.mu.Lock()
	_, still := w.repos[r.root]
	w.mu.Unlock()
	if still {
		w.onChange(r.root)
	}
}

// relevant filters out noise: inside .git only HEAD, the index and refs
// matter (they reveal git commands run elsewhere); objects, logs and our own
// temporary index files do not.
func (r *repo) relevant(path string) bool {
	if rel, ok := under(r.realGitDir, path); ok {
		if rel == "" {
			return false
		}
		base := filepath.Base(rel)
		switch {
		case strings.HasSuffix(base, ".lock"), strings.HasPrefix(base, "quickcommit-index-"):
			return false
		case rel == "HEAD", rel == "index", rel == "packed-refs", rel == "MERGE_HEAD",
			rel == "CHERRY_PICK_HEAD", rel == "REVERT_HEAD", rel == "BISECT_LOG":
			return true
		}
		first, _, _ := strings.Cut(filepath.ToSlash(rel), "/")
		return first == "refs" || first == "rebase-merge" || first == "rebase-apply"
	}
	_, ok := under(r.realRoot, path)
	return ok
}

// under reports whether path is dir or inside it, and the relative part.
func under(dir, path string) (string, bool) {
	if path == dir {
		return "", true
	}
	if strings.HasPrefix(path, dir+string(filepath.Separator)) {
		return path[len(dir)+1:], true
	}
	return "", false
}

func realPath(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}
