package git

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

// IDE-level branch data (recent checkouts, favourites) lives in
// <gitdir>/quickcommit/, never in the working tree.
const (
	recentBranchesFile   = "recent-branches.json"
	favoriteBranchesFile = "favorite-branches.json"
	maxRecentBranches    = 10
)

var branchPrefsMu sync.Mutex

func (r *Repo) branchPrefsPath(name string) string {
	return filepath.Join(r.GitDir, "quickcommit", name)
}

func (r *Repo) readBranchPrefs(name string) ([]string, bool) {
	b, err := os.ReadFile(r.branchPrefsPath(name))
	if err != nil {
		return []string{}, false
	}
	var list []string
	if json.Unmarshal(b, &list) != nil {
		return []string{}, false
	}
	return list, true
}

func (r *Repo) writeBranchPrefs(name string, list []string) error {
	p := r.branchPrefsPath(name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	b, err := json.Marshal(list)
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// RecentBranches returns local branches checked out recently, newest
// first. Until QuickCommit has recorded any, it reads them from the reflog.
func (r *Repo) RecentBranches(ctx context.Context) []string {
	branchPrefsMu.Lock()
	list, ok := r.readBranchPrefs(recentBranchesFile)
	branchPrefsMu.Unlock()
	if ok {
		return list
	}
	return r.reflogBranches(ctx)
}

// reflogBranches reads "checkout: moving from a to b" entries.
func (r *Repo) reflogBranches(ctx context.Context) []string {
	out, err := r.gitEn(ctx, "reflog", "show", "--format=%gs", "-n", "200", "HEAD", "--")
	list := []string{}
	if err != nil {
		return list
	}
	for _, line := range strings.Split(string(out), "\n") {
		rest, ok := strings.CutPrefix(line, "checkout: moving from ")
		if !ok {
			continue
		}
		_, to, ok := strings.Cut(rest, " to ")
		if !ok || slices.Contains(list, to) || !r.RefExists(ctx, "refs/heads/"+to) {
			continue
		}
		list = append(list, to)
		if len(list) >= maxRecentBranches {
			break
		}
	}
	return list
}

// AddRecentBranch records a checkout of a local branch.
func (r *Repo) AddRecentBranch(name string) {
	if name == "" {
		return
	}
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	list, ok := r.readBranchPrefs(recentBranchesFile)
	if !ok {
		branchPrefsMu.Unlock()
		list = r.reflogBranches(context.Background())
		branchPrefsMu.Lock()
	}
	list = slices.DeleteFunc(list, func(s string) bool { return s == name })
	list = append([]string{name}, list...)
	if len(list) > maxRecentBranches {
		list = list[:maxRecentBranches]
	}
	r.writeBranchPrefs(recentBranchesFile, list)
}

// FavoriteBranches returns the starred refs (refs/heads/x, refs/remotes/o/x).
func (r *Repo) FavoriteBranches() []string {
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	list, _ := r.readBranchPrefs(favoriteBranchesFile)
	return list
}

// SetFavoriteBranch stars or unstars a ref.
func (r *Repo) SetFavoriteBranch(ref string, favorite bool) error {
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	list, _ := r.readBranchPrefs(favoriteBranchesFile)
	list = slices.DeleteFunc(list, func(s string) bool { return s == ref })
	if favorite {
		list = append(list, ref)
	}
	return r.writeBranchPrefs(favoriteBranchesFile, list)
}

// renameInLists follows a local branch rename in the recent and favourite lists.
func (r *Repo) renameInLists(from, to string) {
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	if list, ok := r.readBranchPrefs(recentBranchesFile); ok {
		for i := range list {
			if list[i] == from {
				list[i] = to
			}
		}
		r.writeBranchPrefs(recentBranchesFile, list)
	}
	if list, ok := r.readBranchPrefs(favoriteBranchesFile); ok {
		for i := range list {
			if list[i] == "refs/heads/"+from {
				list[i] = "refs/heads/" + to
			}
		}
		r.writeBranchPrefs(favoriteBranchesFile, list)
	}
}

// removeFromLists forgets a deleted local branch.
func (r *Repo) removeFromLists(name string) {
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	if list, ok := r.readBranchPrefs(recentBranchesFile); ok {
		r.writeBranchPrefs(recentBranchesFile, slices.DeleteFunc(list, func(s string) bool { return s == name }))
	}
	if list, ok := r.readBranchPrefs(favoriteBranchesFile); ok {
		r.writeBranchPrefs(favoriteBranchesFile, slices.DeleteFunc(list, func(s string) bool { return s == "refs/heads/"+name }))
	}
}
