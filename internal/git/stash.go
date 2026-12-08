package git

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Stash is one entry of `git stash list`.
type Stash struct {
	Index        int    `json:"index"` // n in stash@{n}
	Ref          string `json:"ref"`   // stash@{n}
	Hash         string `json:"hash"`
	Message      string `json:"message"` // "On main: message" or "WIP on main: …"
	Time         int64  `json:"time"`    // Unix seconds
	Base         string `json:"base"`    // the commit the stash was made on (stash^1)
	HasUntracked bool   `json:"hasUntracked"`
}

// stashEnv turns literal pathspecs off again: git stash uses pathspec magic
// (":/") internally, which GIT_LITERAL_PATHSPECS breaks.
var stashEnv = []string{"GIT_LITERAL_PATHSPECS=0"}

func (r *Repo) stash(ctx context.Context, args ...string) ([]byte, error) {
	return r.GitWith(ctx, stashEnv, nil, append([]string{"stash"}, args...)...)
}

// Stashes lists the stash entries, newest first.
func (r *Repo) Stashes(ctx context.Context) ([]Stash, error) {
	out, err := r.stash(ctx, "list", "--format=%H%x1f%gd%x1f%gs%x1f%ct%x1f%P%x1e")
	if err != nil {
		return nil, err
	}
	list := []Stash{}
	for _, rec := range strings.Split(string(out), "\x1e") {
		rec = strings.TrimLeft(rec, "\n")
		f := strings.Split(rec, "\x1f")
		if len(f) != 5 {
			continue
		}
		t, _ := strconv.ParseInt(f[3], 10, 64)
		parents := strings.Fields(f[4])
		s := Stash{Ref: f[1], Hash: f[0], Message: f[2], Time: t, HasUntracked: len(parents) >= 3}
		if len(parents) > 0 {
			s.Base = parents[0]
		}
		if n, ok := strings.CutPrefix(f[1], "stash@{"); ok {
			s.Index, _ = strconv.Atoi(strings.TrimSuffix(n, "}"))
		}
		list = append(list, s)
	}
	return list, nil
}

// stashRef finds the current stash@{n} of a stash commit, so actions work
// on the entry the user picked even if the list changed since.
func (r *Repo) stashRef(ctx context.Context, hash string) (string, error) {
	list, err := r.Stashes(ctx)
	if err != nil {
		return "", err
	}
	for _, s := range list {
		if s.Hash == hash {
			return s.Ref, nil
		}
	}
	return "", fmt.Errorf("that stash no longer exists")
}

// StashOptions are the choices of the Stash Changes dialog.
type StashOptions struct {
	Message          string `json:"message"`
	KeepIndex        bool   `json:"keepIndex"`
	IncludeUntracked bool   `json:"includeUntracked"`
}

// StashPush stashes the local changes. It returns false when there was
// nothing to stash.
func (r *Repo) StashPush(ctx context.Context, opts StashOptions) (bool, error) {
	before, _ := r.Git(ctx, "rev-parse", "--quiet", "--verify", "refs/stash")
	args := []string{"push"}
	if m := strings.TrimSpace(opts.Message); m != "" {
		args = append(args, "--message", m)
	}
	if opts.KeepIndex {
		args = append(args, "--keep-index")
	}
	if opts.IncludeUntracked {
		args = append(args, "--include-untracked")
	}
	if _, err := r.stash(ctx, args...); err != nil {
		return false, err
	}
	after, _ := r.Git(ctx, "rev-parse", "--quiet", "--verify", "refs/stash")
	return strings.TrimSpace(string(after)) != "" && string(after) != string(before), nil
}

// StashFile is one file of a stash entry.
type StashFile struct {
	Path      string `json:"path"`
	OrigPath  string `json:"origPath,omitempty"`
	Status    Status `json:"status"`
	Untracked bool   `json:"untracked"` // from the untracked part (stash^3)
}

// StashFiles lists what a stash changes against the commit it was made on,
// plus the untracked files it holds.
func (r *Repo) StashFiles(ctx context.Context, hash string) ([]StashFile, error) {
	if hash == "" || hash[0] == '-' {
		return nil, fmt.Errorf("bad stash %q", hash)
	}
	out, err := r.Git(ctx, "diff", "--name-status", "-z", "-M", hash+"^1", hash, "--")
	if err != nil {
		return nil, err
	}
	files := parseNameStatus(string(out))
	if _, err := r.Git(ctx, "rev-parse", "--quiet", "--verify", hash+"^3"); err == nil {
		out, err := r.Git(ctx, "ls-tree", "-r", "-z", "--name-only", hash+"^3")
		if err != nil {
			return nil, err
		}
		for _, p := range strings.Split(string(out), "\x00") {
			if p != "" {
				files = append(files, StashFile{Path: p, Status: StatusUntracked, Untracked: true})
			}
		}
	}
	return files, nil
}

// parseNameStatus reads `git diff --name-status -z`.
func parseNameStatus(out string) []StashFile {
	files := []StashFile{}
	f := strings.Split(out, "\x00")
	for i := 0; i < len(f); i++ {
		code := f[i]
		if code == "" {
			continue
		}
		st := StatusModified
		switch code[0] {
		case 'A':
			st = StatusAdded
		case 'D':
			st = StatusDeleted
		case 'R', 'C':
			if i+2 < len(f) {
				files = append(files, StashFile{OrigPath: f[i+1], Path: f[i+2], Status: StatusRenamed})
			}
			i += 2
			continue
		case 'U':
			st = StatusConflict
		}
		if i+1 < len(f) {
			files = append(files, StashFile{Path: f[i+1], Status: st})
		}
		i++
	}
	return files
}

// StashResult says how applying a stash went.
type StashResult struct {
	Conflicts bool   `json:"conflicts"` // the stash was applied with conflicts (and not dropped)
	Output    string `json:"output"`
}

// StashApply applies a stash (and, with pop, drops it if it applied
// cleanly). index also restores what was staged.
func (r *Repo) StashApply(ctx context.Context, hash string, pop, index bool) (*StashResult, error) {
	ref, err := r.stashRef(ctx, hash)
	if err != nil {
		return nil, err
	}
	args := []string{"apply"}
	if pop {
		args[0] = "pop"
	}
	if index {
		args = append(args, "--index")
	}
	args = append(args, ref)
	out, err := r.stash(ctx, args...)
	if err != nil {
		if c, cerr := r.Conflicts(ctx); cerr == nil && len(c) > 0 {
			msg := string(out)
			var ge *Error
			if errors.As(err, &ge) {
				msg = ge.Output
			}
			return &StashResult{Conflicts: true, Output: strings.TrimSpace(msg)}, nil
		}
		return nil, err
	}
	return &StashResult{Output: strings.TrimSpace(string(out))}, nil
}

// StashBranch creates branch at the stash's base commit, checks it out,
// applies the stash there and drops it.
func (r *Repo) StashBranch(ctx context.Context, hash, branch string) error {
	ref, err := r.stashRef(ctx, hash)
	if err != nil {
		return err
	}
	branch = strings.TrimSpace(branch)
	if branch == "" || strings.HasPrefix(branch, "-") {
		return fmt.Errorf("bad branch name %q", branch)
	}
	_, err = r.stash(ctx, "branch", branch, ref)
	return err
}

// StashDrop deletes one stash entry.
func (r *Repo) StashDrop(ctx context.Context, hash string) error {
	ref, err := r.stashRef(ctx, hash)
	if err != nil {
		return err
	}
	_, err = r.stash(ctx, "drop", ref)
	return err
}

// StashClear deletes every stash entry.
func (r *Repo) StashClear(ctx context.Context) error {
	_, err := r.stash(ctx, "clear")
	return err
}
