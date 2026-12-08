package git

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// State is an operation the repository is in the middle of.
type State string

const (
	StateClean         State = ""
	StateMerging       State = "merging"
	StateRebasing      State = "rebasing"
	StateCherryPicking State = "cherry-picking"
	StateReverting     State = "reverting"
	StateBisecting     State = "bisecting"
)

// State reports whether a merge, rebase, cherry-pick, revert or bisect is in progress.
func (r *Repo) State() State {
	exists := func(name string) bool {
		_, err := os.Stat(filepath.Join(r.GitDir, name))
		return err == nil
	}
	switch {
	case exists("rebase-merge"), exists("rebase-apply"):
		return StateRebasing
	case exists("MERGE_HEAD"):
		return StateMerging
	case exists("CHERRY_PICK_HEAD"):
		return StateCherryPicking
	case exists("REVERT_HEAD"):
		return StateReverting
	case exists("BISECT_LOG"):
		return StateBisecting
	}
	return StateClean
}

// CommitInfo is one entry of the history.
type CommitInfo struct {
	Hash    string   `json:"hash"`
	Parents []string `json:"parents"`
	Author  string   `json:"author"`
	Email   string   `json:"email"`
	Time    int64    `json:"time"` // author time, Unix seconds
	Subject string   `json:"subject"`
	Refs    []Ref    `json:"refs"` // branches and tags pointing here
}

// RefKind says what a ref label is.
type RefKind string

const (
	RefBranch RefKind = "branch" // local branch
	RefRemote RefKind = "remote" // remote-tracking branch, e.g. origin/main
	RefTag    RefKind = "tag"
	RefHead   RefKind = "head" // detached HEAD
)

// Ref is a branch or tag label on a commit.
type Ref struct {
	Name    string  `json:"name"`    // short name: main, origin/main, v1.0
	Kind    RefKind `json:"kind"`    //
	Current bool    `json:"current"` // the branch HEAD is on
}

// logFormat separates fields with 0x1f and records with 0x1e, which never
// appear in names or subjects.
const logFormat = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1e"

// Log returns up to limit commits reachable from HEAD (or from all refs), newest first.
func (r *Repo) Log(ctx context.Context, limit int, all bool) ([]CommitInfo, error) {
	if !r.HasHead(ctx) && !all {
		return []CommitInfo{}, nil
	}
	args := []string{"log", "--topo-order", "--decorate=full", "--format=" + logFormat, "-n", strconv.Itoa(limit)}
	if all {
		args = append(args, "--all")
	}
	out, err := r.Git(ctx, args...)
	if err != nil {
		return nil, err
	}
	return parseLog(string(out)), nil
}

// LastCommit returns HEAD's commit, or nil on an unborn branch.
func (r *Repo) LastCommit(ctx context.Context) (*CommitInfo, error) {
	if !r.HasHead(ctx) {
		return nil, nil
	}
	commits, err := r.Log(ctx, 1, false)
	if err != nil || len(commits) == 0 {
		return nil, err
	}
	return &commits[0], nil
}

func parseLog(out string) []CommitInfo {
	commits := []CommitInfo{}
	for _, rec := range strings.Split(out, "\x1e") {
		rec = strings.TrimLeft(rec, "\n")
		if rec == "" {
			continue
		}
		f := strings.Split(rec, "\x1f")
		if len(f) != 7 {
			continue
		}
		t, _ := strconv.ParseInt(f[4], 10, 64)
		c := CommitInfo{Hash: f[0], Parents: strings.Fields(f[1]), Author: f[2], Email: f[3], Time: t, Subject: f[5], Refs: parseRefs(f[6])}
		commits = append(commits, c)
	}
	return commits
}

// parseRefs reads `%D` output from `git log --decorate=full`:
// "HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1".
func parseRefs(d string) []Ref {
	refs := []Ref{}
	if d == "" {
		return refs
	}
	for _, item := range strings.Split(d, ", ") {
		current := false
		if rest, ok := strings.CutPrefix(item, "HEAD -> "); ok {
			item, current = rest, true
		}
		item = strings.TrimPrefix(item, "tag: ")
		switch {
		case item == "HEAD":
			refs = append(refs, Ref{Name: "HEAD", Kind: RefHead})
		case strings.HasPrefix(item, "refs/heads/"):
			refs = append(refs, Ref{Name: strings.TrimPrefix(item, "refs/heads/"), Kind: RefBranch, Current: current})
		case strings.HasPrefix(item, "refs/remotes/"):
			name := strings.TrimPrefix(item, "refs/remotes/")
			if !strings.HasSuffix(name, "/HEAD") {
				refs = append(refs, Ref{Name: name, Kind: RefRemote})
			}
		case strings.HasPrefix(item, "refs/tags/"):
			refs = append(refs, Ref{Name: strings.TrimPrefix(item, "refs/tags/"), Kind: RefTag})
		}
	}
	return refs
}
