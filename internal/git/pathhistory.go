package git

import (
	"bytes"
	"context"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

// PathRevision is one commit in the history of a file or directory.
type PathRevision struct {
	Hash    string   `json:"hash"`
	Parents []string `json:"parents"`
	Author  string   `json:"author"`
	Email   string   `json:"email"`
	Time    int64    `json:"time"` // author time, Unix seconds
	Subject string   `json:"subject"`
	// For a file: its path in this commit, its path in the parent when this
	// commit renamed it, and how this commit changed it (empty for a merge
	// that lists no change).
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Status  Status `json:"status,omitempty"`
}

// PathHistory is a page of `git log -- path`, newest first.
type PathHistory struct {
	IsDir     bool           `json:"isDir"`
	Revisions []PathRevision `json:"revisions"`
	More      bool           `json:"more"` // older commits exist past this page
}

// historyFormat starts each record with 0x1e and separates fields with
// 0x1f; with -z the header ends in NUL, then the name-status entries follow.
const historyFormat = "%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s"

// HistoryOfPath lists the commits that changed path ("" for the whole
// repository), following renames for a single file. skip and limit page
// through it.
func (r *Repo) HistoryOfPath(ctx context.Context, path string, skip, limit int) (*PathHistory, error) {
	isDir, err := r.IsDirectory(ctx, path)
	if err != nil {
		return nil, err
	}
	h := &PathHistory{IsDir: isDir, Revisions: []PathRevision{}}
	if !r.HasHead(ctx) {
		return h, nil
	}
	if limit <= 0 {
		limit = 500
	}
	args := []string{"-c", "core.quotePath=false", "log", "--no-show-signature", "-z", "--format=" + historyFormat,
		"--skip=" + strconv.Itoa(max(0, skip)), "-n", strconv.Itoa(limit + 1)}
	if !isDir {
		args = append(args, "--follow", "--name-status", "-M")
	}
	args = append(args, "HEAD")
	if path != "" {
		args = append(args, "--", path)
	}
	out, err := r.Git(ctx, args...)
	if err != nil {
		return nil, err
	}
	cur := path
	for _, rec := range bytes.Split(out, []byte{0x1e}) {
		header, rest, _ := bytes.Cut(rec, []byte{0})
		f := strings.Split(string(header), "\x1f")
		if len(f) != 6 {
			continue
		}
		t, _ := strconv.ParseInt(f[4], 10, 64)
		rev := PathRevision{Hash: f[0], Parents: strings.Fields(f[1]), Author: f[2], Email: f[3], Time: t, Subject: f[5]}
		if !isDir {
			rev.Path = cur
			if changes := hfParseNameStatus(bytes.TrimLeft(rest, "\n")); len(changes) > 0 {
				c := changes[0]
				rev.Path, rev.OldPath, rev.Status = c.Path, c.OldPath, c.Status
				if c.OldPath != "" {
					cur = c.OldPath // older commits know the file by its old name
				} else {
					cur = c.Path
				}
			}
		} else {
			rev.Path = path
		}
		h.Revisions = append(h.Revisions, rev)
	}
	if len(h.Revisions) > limit {
		h.Revisions, h.More = h.Revisions[:limit], true
	}
	return h, nil
}

// PathChange is a file changed between two revisions.
type PathChange struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"` // for renames and copies
	Status  Status `json:"status"`            // added, modified, deleted or renamed
}

// hfParseNameStatus reads `--name-status -z` output.
func hfParseNameStatus(out []byte) []PathChange {
	changes := []PathChange{}
	f := bytes.Split(out, []byte{0})
	for i := 0; i < len(f); i++ {
		code := string(bytes.TrimSpace(f[i]))
		if code == "" {
			continue
		}
		switch code[0] {
		case 'R', 'C':
			if i+2 >= len(f) {
				return changes
			}
			c := PathChange{OldPath: string(f[i+1]), Path: string(f[i+2]), Status: StatusRenamed}
			if code[0] == 'C' {
				c.Status = StatusAdded
			}
			changes = append(changes, c)
			i += 2
		case 'A', 'M', 'D', 'T', 'U', 'X':
			if i+1 >= len(f) {
				return changes
			}
			st := StatusModified
			switch code[0] {
			case 'A':
				st = StatusAdded
			case 'D':
				st = StatusDeleted
			}
			changes = append(changes, PathChange{Path: string(f[i+1]), Status: st})
			i++
		}
	}
	return changes
}

// PathChangesInCommit lists the files a commit changed (compared with its
// first parent) under path ("" for all).
func (r *Repo) PathChangesInCommit(ctx context.Context, hash, path string) ([]PathChange, error) {
	if err := hfCheckRev(hash); err != nil {
		return nil, err
	}
	args := []string{"-c", "core.quotePath=false", "diff-tree", "-r", "-z", "--no-commit-id", "--name-status", "-M", "--no-ext-diff"}
	if parent, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", hash+"^1"); err == nil {
		args = append(args, strings.TrimSpace(string(parent)), hash)
	} else {
		args = append(args, "--root", hash)
	}
	return r.hfNameStatus(ctx, args, path)
}

// PathChangesBetween lists the files that differ between two revisions
// under path ("" for all); to may be Worktree for the files on disk
// (untracked files aren't included).
func (r *Repo) PathChangesBetween(ctx context.Context, from, to, path string) ([]PathChange, error) {
	if err := hfCheckRev(from); err != nil {
		return nil, err
	}
	args := []string{"-c", "core.quotePath=false", "diff", "-z", "--name-status", "-M", "--no-ext-diff", "--ignore-submodules=dirty", from}
	if to != Worktree {
		if err := hfCheckRev(to); err != nil {
			return nil, err
		}
		args = append(args, to)
	}
	return r.hfNameStatus(ctx, args, path)
}

func (r *Repo) hfNameStatus(ctx context.Context, args []string, path string) ([]PathChange, error) {
	if path != "" {
		if !filepath.IsLocal(filepath.FromSlash(path)) {
			return nil, fmt.Errorf("path outside the repository: %q", path)
		}
		args = append(args, "--", path)
	}
	out, err := r.Git(ctx, args...)
	if err != nil {
		return nil, err
	}
	return hfParseNameStatus(out), nil
}

// RefComparison is the file list of a branch comparison.
type RefComparison struct {
	Base  string       `json:"base"` // left side of the file diffs: the merge base (A...B) or A itself
	Files []PathChange `json:"files"`
}

// CompareRefs lists the files that differ between a and b: with threeDot,
// what b changed since it forked from a (`git diff A...B`), else the plain
// difference between the two.
func (r *Repo) CompareRefs(ctx context.Context, a, b string, threeDot bool) (*RefComparison, error) {
	if err := hfCheckRev(a); err != nil {
		return nil, err
	}
	if err := hfCheckRev(b); err != nil {
		return nil, err
	}
	base := a
	if threeDot {
		out, err := r.Git(ctx, "merge-base", a, b)
		if err != nil {
			return nil, fmt.Errorf("%s and %s have no common ancestor", a, b)
		}
		base = strings.TrimSpace(string(out))
	}
	files, err := r.PathChangesBetween(ctx, base, b, "")
	if err != nil {
		return nil, err
	}
	return &RefComparison{Base: base, Files: files}, nil
}

// RefChoice is a branch or tag to compare with.
type RefChoice struct {
	Name    string  `json:"name"` // short name
	Kind    RefKind `json:"kind"` // branch, remote or tag
	Current bool    `json:"current"`
}

// RefChoices lists local branches, remote-tracking branches and tags.
func (r *Repo) RefChoices(ctx context.Context) ([]RefChoice, error) {
	out, err := r.Git(ctx, "for-each-ref", "--format=%(refname)%1f%(HEAD)", "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	refs := []RefChoice{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		name, head, _ := strings.Cut(line, "\x1f")
		switch {
		case strings.HasPrefix(name, "refs/heads/"):
			refs = append(refs, RefChoice{Name: strings.TrimPrefix(name, "refs/heads/"), Kind: RefBranch, Current: head == "*"})
		case strings.HasPrefix(name, "refs/remotes/"):
			if !strings.HasSuffix(name, "/HEAD") {
				refs = append(refs, RefChoice{Name: strings.TrimPrefix(name, "refs/remotes/"), Kind: RefRemote})
			}
		case strings.HasPrefix(name, "refs/tags/"):
			refs = append(refs, RefChoice{Name: strings.TrimPrefix(name, "refs/tags/"), Kind: RefTag})
		}
	}
	return refs, nil
}

// ResolveCommitish returns the full hash of the commit rev names.
func (r *Repo) ResolveCommitish(ctx context.Context, rev string) (string, error) {
	if err := hfCheckRev(rev); err != nil {
		return "", err
	}
	out, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", "--end-of-options", rev+"^{commit}")
	if err != nil {
		return "", fmt.Errorf("unknown revision %q", rev)
	}
	return strings.TrimSpace(string(out)), nil
}

func hfCheckRev(rev string) error {
	if rev == "" || rev[0] == '-' || strings.ContainsAny(rev, "\x00\n") {
		return fmt.Errorf("bad revision %q", rev)
	}
	return nil
}

// LineRevision is a commit that changed some of the selected lines, with
// the part of its diff that touches them.
type LineRevision struct {
	Hash    string   `json:"hash"`
	Parents []string `json:"parents"`
	Author  string   `json:"author"`
	Email   string   `json:"email"`
	Time    int64    `json:"time"`
	Subject string   `json:"subject"`
	Path    string   `json:"path"`              // the file's path in this commit
	OldPath string   `json:"oldPath,omitempty"` // its path in the parent, when renamed
	Patch   string   `json:"patch"`             // unified diff limited to the lines
}

// HistoryOfLines is `git log -L start,end:path` for lines of the working
// tree file: the range is first mapped onto HEAD's version, so lines that
// moved because of uncommitted edits still find their history.
func (r *Repo) HistoryOfLines(ctx context.Context, path string, start, end, limit int) ([]LineRevision, error) {
	if !filepath.IsLocal(filepath.FromSlash(path)) {
		return nil, fmt.Errorf("path outside the repository: %q", path)
	}
	if !r.HasHead(ctx) {
		return []LineRevision{}, nil
	}
	if _, err := r.Git(ctx, "cat-file", "-e", "HEAD:"+path); err != nil {
		return nil, fmt.Errorf("%s has no committed history", path)
	}
	if start > end {
		start, end = end, start
	}
	changes, err := r.WorktreeLineChanges(ctx, path)
	if err != nil {
		return nil, err
	}
	from, to := MapLineToOld(changes, max(1, start)), MapLineToOld(changes, max(1, end))
	if limit <= 0 {
		limit = 300
	}
	out, err := r.Git(ctx, "-c", "core.quotePath=false", "log", "--no-show-signature", "--no-color", "--no-ext-diff",
		"--src-prefix=a/", "--dst-prefix=b/", "--format="+historyFormat, "-n", strconv.Itoa(limit),
		fmt.Sprintf("-L%d,%d:%s", from, to, path), "HEAD")
	if err != nil {
		return nil, err
	}
	return hfParseLineLog(string(out)), nil
}

func hfParseLineLog(out string) []LineRevision {
	revs := []LineRevision{}
	for _, rec := range strings.Split(out, "\x1e") {
		header, patch, _ := strings.Cut(rec, "\n")
		f := strings.Split(header, "\x1f")
		if len(f) != 6 {
			continue
		}
		t, _ := strconv.ParseInt(f[4], 10, 64)
		rev := LineRevision{Hash: f[0], Parents: strings.Fields(f[1]), Author: f[2], Email: f[3], Time: t, Subject: f[5]}
		rev.Patch = strings.TrimLeft(patch, "\n")
		var oldPath, newPath string
		for _, line := range strings.Split(rev.Patch, "\n") {
			if p, ok := strings.CutPrefix(line, "--- "); ok && oldPath == "" {
				oldPath = p
			} else if p, ok := strings.CutPrefix(line, "+++ "); ok && newPath == "" {
				newPath = p
				break
			}
		}
		oldPath = strings.TrimPrefix(hfUnquotePath(oldPath), "a/")
		newPath = strings.TrimPrefix(hfUnquotePath(newPath), "b/")
		if newPath == "/dev/null" {
			newPath = oldPath
		}
		rev.Path = newPath
		if oldPath != "/dev/null" && oldPath != newPath {
			rev.OldPath = oldPath
		}
		revs = append(revs, rev)
	}
	return revs
}
