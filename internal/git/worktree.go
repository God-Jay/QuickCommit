package git

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
)

// WorktreeInfo is one entry of `git worktree list --porcelain`.
type WorktreeInfo struct {
	Path     string `json:"path"`
	Head     string `json:"head"`   // commit checked out
	Branch   string `json:"branch"` // short name; empty when detached
	Detached bool   `json:"detached"`
	Bare     bool   `json:"bare"`
	Locked   bool   `json:"locked"`
	Prunable bool   `json:"prunable"` // its directory is gone
	Main     bool   `json:"main"`     // the main working tree (listed first)
	Current  bool   `json:"current"`  // this repository's own working tree
}

// Worktrees lists the repository's working trees, the main one first.
func (r *Repo) Worktrees(ctx context.Context) ([]WorktreeInfo, error) {
	out, err := r.Git(ctx, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	return parseWorktrees(string(out), r.Root), nil
}

func parseWorktrees(out, root string) []WorktreeInfo {
	list := []WorktreeInfo{}
	var cur *WorktreeInfo
	flush := func() {
		if cur != nil {
			list = append(list, *cur)
			cur = nil
		}
	}
	for _, line := range strings.Split(out, "\x00") {
		if line == "" {
			flush() // an empty field ends a record
			continue
		}
		key, val, _ := strings.Cut(line, " ")
		if key == "worktree" {
			flush()
			cur = &WorktreeInfo{Path: val, Main: len(list) == 0}
			cur.Current = samePath(val, root)
			continue
		}
		if cur == nil {
			continue
		}
		switch key {
		case "HEAD":
			cur.Head = val
		case "branch":
			cur.Branch = strings.TrimPrefix(val, "refs/heads/")
		case "detached":
			cur.Detached = true
		case "bare":
			cur.Bare = true
		case "locked":
			cur.Locked = true
		case "prunable":
			cur.Prunable = true
		}
	}
	flush()
	return list
}

func samePath(a, b string) bool {
	ea, err1 := filepath.EvalSymlinks(a)
	eb, err2 := filepath.EvalSymlinks(b)
	if err1 == nil && err2 == nil {
		return ea == eb
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

// AddWorktreeOptions are the choices of the Add Worktree dialog.
type AddWorktreeOptions struct {
	Path       string `json:"path"`
	Branch     string `json:"branch"`     // existing branch to check out, or the name of the new one
	NewBranch  bool   `json:"newBranch"`  // create Branch
	StartPoint string `json:"startPoint"` // for a new branch; empty = HEAD
}

// AddWorktree creates a working tree at opts.Path.
func (r *Repo) AddWorktree(ctx context.Context, opts AddWorktreeOptions) error {
	path := strings.TrimSpace(opts.Path)
	if path == "" {
		return fmt.Errorf("choose a folder for the worktree")
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(filepath.Dir(r.Root), path)
	}
	branch := strings.TrimSpace(opts.Branch)
	for _, v := range []string{branch, opts.StartPoint} {
		if strings.HasPrefix(v, "-") {
			return fmt.Errorf("bad name %q", v)
		}
	}
	args := []string{"worktree", "add"}
	switch {
	case opts.NewBranch:
		if branch == "" {
			return fmt.Errorf("enter a name for the new branch")
		}
		args = append(args, "-b", branch, "--", path)
		if opts.StartPoint != "" {
			args = append(args, opts.StartPoint)
		}
	case branch != "":
		args = append(args, "--", path, branch)
	default:
		args = append(args, "--detach", "--", path)
	}
	_, err := r.Git(ctx, args...)
	return err
}

// RemoveWorktree deletes a linked working tree. Without force git refuses
// when it has local changes or untracked files.
func (r *Repo) RemoveWorktree(ctx context.Context, path string, force bool) error {
	list, err := r.Worktrees(ctx)
	if err != nil {
		return err
	}
	for _, w := range list {
		if samePath(w.Path, path) {
			if w.Main {
				return fmt.Errorf("the main working tree can't be removed")
			}
			args := []string{"worktree", "remove"}
			if force {
				args = append(args, "--force")
			}
			_, err := r.Git(ctx, append(args, "--", w.Path)...)
			return err
		}
	}
	return fmt.Errorf("%s is not a worktree of this repository", path)
}

// PruneWorktrees forgets worktrees whose directories were deleted.
func (r *Repo) PruneWorktrees(ctx context.Context) error {
	_, err := r.Git(ctx, "worktree", "prune")
	return err
}
