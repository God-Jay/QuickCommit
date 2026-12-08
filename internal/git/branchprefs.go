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
	recentBranchesFile = "recent-branches.json"
	maxRecentBranches  = 10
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

// Favourite branches are shared with the Log's branch panel:
// <gitdir>/quickcommit/favorites.json holds {"branches": ["main", "origin/x"]}
// (short names; remote branches as <remote>/<branch>). Other keys in the
// file are kept as they are.
const popupFavoritesFile = "favorites.json"

// readPopupFavorites returns the whole document and its branch list.
func (r *Repo) readPopupFavorites() (map[string]json.RawMessage, []string) {
	doc := map[string]json.RawMessage{}
	names := []string{}
	b, err := os.ReadFile(r.branchPrefsPath(popupFavoritesFile))
	if err != nil || json.Unmarshal(b, &doc) != nil || doc == nil {
		return map[string]json.RawMessage{}, names
	}
	if raw, ok := doc["branches"]; ok {
		if json.Unmarshal(raw, &names) != nil || names == nil {
			names = []string{}
		}
	}
	return doc, names
}

func (r *Repo) writePopupFavorites(doc map[string]json.RawMessage, names []string) error {
	raw, err := json.Marshal(names)
	if err != nil {
		return err
	}
	doc["branches"] = raw
	p := r.branchPrefsPath(popupFavoritesFile)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// popupShortRef turns refs/heads/x into x and refs/remotes/o/x into o/x,
// the names favorites.json uses.
func popupShortRef(ref string) string {
	if s, ok := strings.CutPrefix(ref, "refs/heads/"); ok {
		return s
	}
	if s, ok := strings.CutPrefix(ref, "refs/remotes/"); ok {
		return s
	}
	return ref
}

// PopupFavorites returns the starred branches' short names (main, origin/x).
func (r *Repo) PopupFavorites() []string {
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	_, names := r.readPopupFavorites()
	return names
}

// SetPopupFavorite stars or unstars a branch, given as a full ref
// (refs/heads/x, refs/remotes/o/x) or a short name.
func (r *Repo) SetPopupFavorite(ref string, favorite bool) error {
	name := popupShortRef(ref)
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	doc, names := r.readPopupFavorites()
	names = slices.DeleteFunc(names, func(s string) bool { return s == name })
	if favorite {
		names = append(names, name)
	}
	return r.writePopupFavorites(doc, names)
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
	if doc, names := r.readPopupFavorites(); slices.Contains(names, from) {
		for i := range names {
			if names[i] == from {
				names[i] = to
			}
		}
		r.writePopupFavorites(doc, names)
	}
}

// removeFromLists forgets a deleted local branch.
func (r *Repo) removeFromLists(name string) {
	branchPrefsMu.Lock()
	defer branchPrefsMu.Unlock()
	if list, ok := r.readBranchPrefs(recentBranchesFile); ok {
		r.writeBranchPrefs(recentBranchesFile, slices.DeleteFunc(list, func(s string) bool { return s == name }))
	}
	if doc, names := r.readPopupFavorites(); slices.Contains(names, name) {
		r.writePopupFavorites(doc, slices.DeleteFunc(names, func(s string) bool { return s == name }))
	}
}
