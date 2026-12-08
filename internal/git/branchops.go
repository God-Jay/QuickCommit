package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// englishEnv makes git print untranslated messages: the branch and remote
// operations recognise outcomes ("would be overwritten", "[rejected]") by
// git's own words.
var englishEnv = []string{"LC_ALL=C", "LANGUAGE="}

// withEnglish adds englishEnv to env.
func withEnglish(env ...string) []string {
	return append(append([]string{}, englishEnv...), env...)
}

// gitEn is Git with untranslated messages.
func (r *Repo) gitEn(ctx context.Context, args ...string) ([]byte, error) {
	return r.GitWith(ctx, englishEnv, nil, args...)
}

// gitStash runs a stash command. Stash relies on pathspec magic internally
// (e.g. to clean stashed untracked files), so literal pathspecs are off.
func (r *Repo) gitStash(ctx context.Context, args ...string) ([]byte, error) {
	return r.GitWith(ctx, withEnglish("GIT_LITERAL_PATHSPECS=0"), nil, append([]string{"stash"}, args...)...)
}

// BranchEntry is a branch as the branch popup shows it.
type BranchEntry struct {
	Name     string `json:"name"`     // main, origin/main
	Ref      string `json:"ref"`      // refs/heads/main, refs/remotes/origin/main
	Remote   string `json:"remote"`   // remote name, for remote-tracking branches
	Short    string `json:"short"`    // branch name on the remote (origin/feat/x → feat/x)
	Current  bool   `json:"current"`  // HEAD is on this branch
	Upstream string `json:"upstream"` // local branches: e.g. origin/main
	Gone     bool   `json:"gone"`     // the upstream no longer exists
	Ahead    int    `json:"ahead"`    // commits not on the upstream
	Behind   int    `json:"behind"`   // upstream commits not here
	Hash     string `json:"hash"`
	Time     int64  `json:"time"` // committer time of the tip, Unix seconds
	Subject  string `json:"subject"`
}

// TagEntry is one tag.
type TagEntry struct {
	Name      string `json:"name"`
	Hash      string `json:"hash"` // the commit it points at
	Annotated bool   `json:"annotated"`
	Subject   string `json:"subject"` // annotated tags: first line of the message; else the commit's
	Time      int64  `json:"time"`
}

// BranchList is everything the branch popup shows.
type BranchList struct {
	Head      string        `json:"head"`     // current branch; "" when detached
	HeadHash  string        `json:"headHash"` //
	State     State         `json:"state"`    //
	Local     []BranchEntry `json:"local"`
	Remote    []BranchEntry `json:"remote"`
	Tags      []TagEntry    `json:"tags"`
	Remotes   []string      `json:"remotes"`   // remote names
	Recent    []string      `json:"recent"`    // recently checked out local branches, newest first
	Favorites []string      `json:"favorites"` // full ref names
}

// ListBranches reads local and remote branches, tags, and the IDE-level
// recent and favourite lists.
func (r *Repo) ListBranches(ctx context.Context) (*BranchList, error) {
	l := &BranchList{State: r.State(), Local: []BranchEntry{}, Remote: []BranchEntry{}, Tags: []TagEntry{}}
	if out, err := r.gitEn(ctx, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		l.Head = strings.TrimSpace(string(out))
	}
	if out, err := r.gitEn(ctx, "rev-parse", "--verify", "--quiet", "HEAD"); err == nil {
		l.HeadHash = strings.TrimSpace(string(out))
	}
	remotes, err := r.RemoteNames(ctx)
	if err != nil {
		return nil, err
	}
	l.Remotes = remotes
	out, err := r.gitEn(ctx, "for-each-ref",
		"--format=%(refname)%1f%(objectname)%1f%(upstream:short)%1f%(upstream:track)%1f%(HEAD)%1f%(committerdate:unix)%1f%(contents:subject)",
		"refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.Split(line, "\x1f")
		if len(f) != 7 {
			continue
		}
		b := BranchEntry{Ref: f[0], Hash: f[1], Upstream: f[2], Current: f[4] == "*", Subject: f[6]}
		b.Time, _ = strconv.ParseInt(f[5], 10, 64)
		b.Ahead, b.Behind, b.Gone = parseTrack(f[3])
		switch {
		case strings.HasPrefix(f[0], "refs/heads/"):
			b.Name = strings.TrimPrefix(f[0], "refs/heads/")
			b.Short = b.Name
			l.Local = append(l.Local, b)
		case strings.HasPrefix(f[0], "refs/remotes/"):
			b.Name = strings.TrimPrefix(f[0], "refs/remotes/")
			if strings.HasSuffix(b.Name, "/HEAD") {
				continue
			}
			b.Remote, b.Short = SplitRemoteBranch(remotes, b.Name)
			l.Remote = append(l.Remote, b)
		}
	}
	if l.Tags, err = r.Tags(ctx); err != nil {
		return nil, err
	}
	exists := map[string]bool{}
	for _, b := range l.Local {
		exists[b.Name] = true
	}
	l.Recent = []string{}
	for _, name := range r.RecentBranches(ctx) {
		if exists[name] {
			l.Recent = append(l.Recent, name)
		}
	}
	// favorites.json stores short names; the popup works with full refs.
	l.Favorites = []string{}
	favs := map[string]bool{}
	for _, n := range r.PopupFavorites() {
		favs[n] = true
	}
	for _, list := range [][]BranchEntry{l.Local, l.Remote} {
		for _, b := range list {
			if favs[b.Name] {
				l.Favorites = append(l.Favorites, b.Ref)
			}
		}
	}
	return l, nil
}

// parseTrack reads %(upstream:track): "[ahead 1, behind 2]", "[gone]" or "".
func parseTrack(s string) (ahead, behind int, gone bool) {
	s = strings.Trim(s, "[]")
	if s == "gone" {
		return 0, 0, true
	}
	for _, part := range strings.Split(s, ", ") {
		if v, ok := strings.CutPrefix(part, "ahead "); ok {
			ahead, _ = strconv.Atoi(v)
		} else if v, ok := strings.CutPrefix(part, "behind "); ok {
			behind, _ = strconv.Atoi(v)
		}
	}
	return
}

// SplitRemoteBranch splits "origin/feat/x" into the remote and the branch
// name on it, using the longest matching remote name (remote names may
// contain slashes).
func SplitRemoteBranch(remotes []string, name string) (remote, branch string) {
	for _, rm := range remotes {
		if strings.HasPrefix(name, rm+"/") && len(rm) > len(remote) {
			remote = rm
		}
	}
	if remote == "" {
		remote, branch, _ = strings.Cut(name, "/")
		return remote, branch
	}
	return remote, strings.TrimPrefix(name, remote+"/")
}

// Tags lists tags, newest first.
func (r *Repo) Tags(ctx context.Context) ([]TagEntry, error) {
	out, err := r.gitEn(ctx, "for-each-ref", "--sort=-creatordate",
		"--format=%(refname:strip=2)%1f%(objecttype)%1f%(objectname)%1f%(*objectname)%1f%(contents:subject)%1f%(creatordate:unix)",
		"refs/tags")
	if err != nil {
		return nil, err
	}
	tags := []TagEntry{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.Split(line, "\x1f")
		if len(f) != 6 {
			continue
		}
		t := TagEntry{Name: f[0], Hash: f[2], Annotated: f[1] == "tag", Subject: f[4]}
		if t.Annotated && f[3] != "" {
			t.Hash = f[3]
		}
		t.Time, _ = strconv.ParseInt(f[5], 10, 64)
		tags = append(tags, t)
	}
	return tags, nil
}

// ValidateBranchName checks a new branch name with `git check-ref-format --branch`.
func (r *Repo) ValidateBranchName(ctx context.Context, name string) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("enter a branch name")
	}
	if strings.HasPrefix(name, "-") || strings.HasPrefix(name, "@{") || name == "HEAD" {
		return fmt.Errorf("%q is not a valid branch name", name)
	}
	if _, err := r.gitEn(ctx, "check-ref-format", "--branch", name); err != nil {
		return fmt.Errorf("%q is not a valid branch name", name)
	}
	return nil
}

// ValidateTagName checks a new tag name.
func (r *Repo) ValidateTagName(ctx context.Context, name string) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("enter a tag name")
	}
	if strings.HasPrefix(name, "-") {
		return fmt.Errorf("%q is not a valid tag name", name)
	}
	if _, err := r.gitEn(ctx, "check-ref-format", "refs/tags/"+name); err != nil {
		return fmt.Errorf("%q is not a valid tag name", name)
	}
	return nil
}

// RefExists reports whether a full ref name (refs/heads/x, refs/tags/v1) exists.
func (r *Repo) RefExists(ctx context.Context, ref string) bool {
	_, err := r.gitEn(ctx, "show-ref", "--verify", "--quiet", ref)
	return err == nil
}

// checkRev refuses revisions that git would read as options.
func checkRev(rev string) error {
	if rev == "" || rev[0] == '-' {
		return fmt.Errorf("bad revision %q", rev)
	}
	return nil
}

// ResolveCommit returns the full hash of a revision.
func (r *Repo) ResolveCommit(ctx context.Context, rev string) (string, error) {
	if err := checkRev(rev); err != nil {
		return "", err
	}
	out, err := r.gitEn(ctx, "rev-parse", "--verify", "--quiet", rev+"^{commit}")
	if err != nil {
		return "", fmt.Errorf("%s is not a commit", rev)
	}
	return strings.TrimSpace(string(out)), nil
}

// NewBranchOptions creates a branch.
type NewBranchOptions struct {
	Name       string `json:"name"`
	StartPoint string `json:"startPoint"` // "" = HEAD
	Checkout   bool   `json:"checkout"`
	Overwrite  bool   `json:"overwrite"` // reset an existing branch of that name
}

// CreateBranch creates (or, with Overwrite, resets) a branch and optionally
// checks it out. Checking out can fail with a *LocalChangesError.
func (r *Repo) CreateBranch(ctx context.Context, o NewBranchOptions) error {
	if err := r.ValidateBranchName(ctx, o.Name); err != nil {
		return err
	}
	start := o.StartPoint
	if start == "" {
		start = "HEAD"
	}
	if err := checkRev(start); err != nil {
		return err
	}
	if !o.Overwrite && r.RefExists(ctx, "refs/heads/"+o.Name) {
		return fmt.Errorf("branch %q already exists", o.Name)
	}
	var err error
	switch {
	case o.Checkout && o.Overwrite:
		_, err = r.gitEn(ctx, "switch", "-C", o.Name, start)
	case o.Checkout:
		_, err = r.gitEn(ctx, "switch", "-c", o.Name, start)
	case o.Overwrite:
		_, err = r.gitEn(ctx, "branch", "-f", o.Name, start)
	default:
		_, err = r.gitEn(ctx, "branch", o.Name, start)
	}
	if err != nil {
		return asLocalChanges(err)
	}
	if o.Checkout {
		r.AddRecentBranch(o.Name)
	}
	return nil
}

// LocalChangesError means git refused because local changes (or untracked
// files) would be overwritten.
type LocalChangesError struct {
	Files []string
	Err   error
}

func (e *LocalChangesError) Error() string { return e.Err.Error() }
func (e *LocalChangesError) Unwrap() error { return e.Err }

// asLocalChanges turns git's "would be overwritten" refusal into a *LocalChangesError.
func asLocalChanges(err error) error {
	var ge *Error
	if !errors.As(err, &ge) || !strings.Contains(ge.Output, "would be overwritten") {
		return err
	}
	return &LocalChangesError{Files: overwrittenFiles(ge.Output), Err: err}
}

// overwrittenFiles reads the tab-indented file list git prints after
// "…would be overwritten by checkout:".
func overwrittenFiles(out string) []string {
	files := []string{}
	in := false
	for _, line := range strings.Split(out, "\n") {
		switch {
		case strings.Contains(line, "would be overwritten"):
			in = true
		case in && strings.HasPrefix(line, "\t"):
			files = append(files, strings.TrimSpace(line))
		default:
			in = false
		}
	}
	return files
}

// CheckoutMode says how to deal with local changes.
type CheckoutMode string

const (
	CheckoutNormal CheckoutMode = ""      // fail with *LocalChangesError
	CheckoutSmart  CheckoutMode = "smart" // stash, checkout, unstash
	CheckoutForce  CheckoutMode = "force" // discard local changes
)

// CheckoutRequest names what to check out.
type CheckoutRequest struct {
	Ref string `json:"ref"` // local branch, remote branch (origin/x), tag or revision
	// Remote marks Ref as a remote-tracking branch: a local branch
	// NewBranch (default: the name on the remote) is created to track it,
	// or checked out if it already exists.
	Remote    bool   `json:"remote"`
	NewBranch string `json:"newBranch"`
}

// CheckoutResult reports how a checkout went.
type CheckoutResult struct {
	Branch string `json:"branch"` // branch now checked out; "" when detached
	// Conflicts: the checkout succeeded but restoring the stashed changes
	// conflicted; the stash is kept (Stash is its commit).
	Conflicts bool   `json:"conflicts"`
	Stash     string `json:"stash"`
}

// Checkout switches to a branch, tag or revision. Tags and revisions are
// checked out detached. In CheckoutNormal mode, local changes in the way
// return a *LocalChangesError.
func (r *Repo) Checkout(ctx context.Context, req CheckoutRequest, mode CheckoutMode) (*CheckoutResult, error) {
	if err := checkRev(req.Ref); err != nil {
		return nil, err
	}
	args, branch, err := r.checkoutArgs(ctx, req)
	if err != nil {
		return nil, err
	}
	res := &CheckoutResult{Branch: branch}
	switch mode {
	case CheckoutForce:
		args = append(args[:1], append([]string{"--discard-changes"}, args[1:]...)...)
	case CheckoutSmart:
		stash, err := r.stashForOperation(ctx, "QuickCommit: smart checkout of "+req.Ref, true)
		if err != nil {
			return nil, err
		}
		if _, err := r.gitEn(ctx, args...); err != nil {
			if stash != "" {
				r.popStash(ctx, stash)
			}
			return nil, asLocalChanges(err)
		}
		if branch != "" {
			r.AddRecentBranch(branch)
		}
		if stash != "" {
			conflicts, err := r.popStash(ctx, stash)
			if conflicts {
				res.Conflicts, res.Stash = true, stash
				return res, nil
			}
			if err != nil {
				return nil, fmt.Errorf("checked out %s, but restoring the local changes failed; they are kept in the stash (%s):\n%w", req.Ref, stash[:8], err)
			}
		}
		return res, nil
	}
	if _, err := r.gitEn(ctx, args...); err != nil {
		return nil, asLocalChanges(err)
	}
	if branch != "" {
		r.AddRecentBranch(branch)
	}
	return res, nil
}

func (r *Repo) checkoutArgs(ctx context.Context, req CheckoutRequest) (args []string, branch string, err error) {
	if req.Remote {
		local := req.NewBranch
		if local == "" {
			remotes, err := r.RemoteNames(ctx)
			if err != nil {
				return nil, "", err
			}
			_, local = SplitRemoteBranch(remotes, req.Ref)
		}
		if err := r.ValidateBranchName(ctx, local); err != nil {
			return nil, "", err
		}
		if r.RefExists(ctx, "refs/heads/"+local) {
			return []string{"switch", local}, local, nil
		}
		if !r.RefExists(ctx, "refs/remotes/"+req.Ref) {
			return nil, "", fmt.Errorf("remote branch %s not found", req.Ref)
		}
		return []string{"switch", "-c", local, "--track", "refs/remotes/" + req.Ref}, local, nil
	}
	if r.RefExists(ctx, "refs/heads/"+req.Ref) {
		return []string{"switch", req.Ref}, req.Ref, nil
	}
	if _, err := r.ResolveCommit(ctx, req.Ref); err != nil {
		return nil, "", err
	}
	return []string{"switch", "--detach", req.Ref}, "", nil
}

// stashForOperation stashes local changes before an operation and returns
// the stash commit, or "" when there was nothing to stash.
func (r *Repo) stashForOperation(ctx context.Context, message string, untracked bool) (string, error) {
	before, _ := r.gitEn(ctx, "rev-parse", "--verify", "--quiet", "refs/stash")
	args := []string{"push", "-m", message}
	if untracked {
		args = append(args, "--include-untracked")
	}
	if _, err := r.gitStash(ctx, args...); err != nil {
		return "", fmt.Errorf("could not stash the local changes: %w", err)
	}
	after, _ := r.gitEn(ctx, "rev-parse", "--verify", "--quiet", "refs/stash")
	if len(after) == 0 || bytes.Equal(before, after) {
		return "", nil
	}
	return strings.TrimSpace(string(after)), nil
}

// popStash restores the stash entry with this commit and drops it. On
// conflicts the entry is kept and conflicts is true.
func (r *Repo) popStash(ctx context.Context, commit string) (conflicts bool, err error) {
	ref, err := r.stashRef(ctx, commit)
	if err != nil {
		return false, err
	}
	if _, err := r.gitStash(ctx, "pop", ref); err != nil {
		if r.HasConflicts(ctx) {
			return true, nil
		}
		return false, err
	}
	return false, nil
}

// stashRef finds stash@{n} for a stash commit.
func (r *Repo) stashRef(ctx context.Context, commit string) (string, error) {
	out, err := r.gitStash(ctx, "list", "--format=%H")
	if err != nil {
		return "", err
	}
	for i, h := range strings.Fields(string(out)) {
		if h == commit {
			return fmt.Sprintf("stash@{%d}", i), nil
		}
	}
	return "", fmt.Errorf("stash %s not found", commit)
}

// HasConflicts reports whether the index has unmerged paths.
func (r *Repo) HasConflicts(ctx context.Context) bool {
	out, err := r.gitEn(ctx, "ls-files", "--unmerged")
	return err == nil && len(bytes.TrimSpace(out)) > 0
}

// IsDirty reports whether tracked files differ from HEAD (untracked files
// count only with untracked).
func (r *Repo) IsDirty(ctx context.Context, untracked bool) (bool, error) {
	mode := "--untracked-files=no"
	if untracked {
		mode = "--untracked-files=normal"
	}
	out, err := r.gitEn(ctx, "status", "--porcelain", mode)
	if err != nil {
		return false, err
	}
	return len(bytes.TrimSpace(out)) > 0, nil
}

// RenameBranch renames a local branch.
func (r *Repo) RenameBranch(ctx context.Context, from, to string) error {
	if err := checkRev(from); err != nil {
		return err
	}
	if err := r.ValidateBranchName(ctx, to); err != nil {
		return err
	}
	if !r.RefExists(ctx, "refs/heads/"+from) {
		return fmt.Errorf("branch %q not found", from)
	}
	if r.RefExists(ctx, "refs/heads/"+to) {
		return fmt.Errorf("branch %q already exists", to)
	}
	if _, err := r.gitEn(ctx, "branch", "-m", from, to); err != nil {
		return err
	}
	r.renameInLists(from, to)
	return nil
}

// ErrNotMerged is returned by DeleteBranch when the branch has commits
// that are not merged; delete with force to lose them.
var ErrNotMerged = errors.New("the branch is not fully merged")

// DeleteBranch deletes a local branch. Without force, an unmerged branch
// returns ErrNotMerged.
func (r *Repo) DeleteBranch(ctx context.Context, name string, force bool) error {
	if err := checkRev(name); err != nil {
		return err
	}
	if !r.RefExists(ctx, "refs/heads/"+name) {
		return fmt.Errorf("branch %q not found", name)
	}
	if out, err := r.gitEn(ctx, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil && strings.TrimSpace(string(out)) == name {
		return fmt.Errorf("cannot delete %q: it is the current branch", name)
	}
	flag := "-d"
	if force {
		flag = "-D"
	}
	if _, err := r.gitEn(ctx, "branch", flag, name); err != nil {
		var ge *Error
		if errors.As(err, &ge) && strings.Contains(ge.Output, "not fully merged") {
			return ErrNotMerged
		}
		return err
	}
	r.removeFromLists(name)
	return nil
}

// UnmergedCommits lists commits on branch that HEAD doesn't have, for the
// "delete unmerged branch" confirmation.
func (r *Repo) UnmergedCommits(ctx context.Context, branch string, limit int) ([]CommitInfo, error) {
	return r.CommitsBetween(ctx, "HEAD", branch, limit)
}

// CommitsBetween lists commits reachable from to but not from from, newest first.
func (r *Repo) CommitsBetween(ctx context.Context, from, to string, limit int) ([]CommitInfo, error) {
	if err := checkRev(from); err != nil {
		return nil, err
	}
	if err := checkRev(to); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 1000
	}
	out, err := r.gitEn(ctx, "log", "--topo-order", "--decorate=full", "--format="+logFormat, "-n", strconv.Itoa(limit), to, "--not", from, "--")
	if err != nil {
		return nil, err
	}
	return parseLog(string(out)), nil
}

// SetUpstream makes branch track upstream (e.g. origin/main).
func (r *Repo) SetUpstream(ctx context.Context, branch, upstream string) error {
	if err := checkRev(branch); err != nil {
		return err
	}
	if err := checkRev(upstream); err != nil {
		return err
	}
	_, err := r.gitEn(ctx, "branch", "--set-upstream-to="+upstream, branch)
	return err
}

// UnsetUpstream stops branch tracking anything.
func (r *Repo) UnsetUpstream(ctx context.Context, branch string) error {
	if err := checkRev(branch); err != nil {
		return err
	}
	_, err := r.gitEn(ctx, "branch", "--unset-upstream", branch)
	return err
}

// BranchComparison is "Compare with Current": the commits only on each
// side and the files that differ between the two tips.
type BranchComparison struct {
	Base        string       `json:"base"`        // usually the current branch
	Other       string       `json:"other"`       // the selected branch
	OnlyInOther []CommitInfo `json:"onlyInOther"` // base..other
	OnlyInBase  []CommitInfo `json:"onlyInBase"`  // other..base
	Files       []Change     `json:"files"`       // base → other
}

// CompareBranches compares other with base.
func (r *Repo) CompareBranches(ctx context.Context, base, other string) (*BranchComparison, error) {
	c := &BranchComparison{Base: base, Other: other}
	var err error
	if c.OnlyInOther, err = r.CommitsBetween(ctx, base, other, 1000); err != nil {
		return nil, err
	}
	if c.OnlyInBase, err = r.CommitsBetween(ctx, other, base, 1000); err != nil {
		return nil, err
	}
	if c.Files, err = r.RangeChanges(ctx, base, other); err != nil {
		return nil, err
	}
	return c, nil
}

// RangeChanges lists the files that differ between two revisions. to may
// be Worktree (the files on disk, tracked only); from "" means the empty
// tree (a root commit's changes).
func (r *Repo) RangeChanges(ctx context.Context, from, to string) ([]Change, error) {
	if err := checkRev(to); err != nil {
		return nil, err
	}
	var args []string
	switch {
	case from == "" && to != Worktree:
		args = []string{"diff-tree", "-r", "-z", "-M", "--name-status", "--no-commit-id", "--root", to}
	case to == Worktree:
		if err := checkRev(from); err != nil {
			return nil, err
		}
		args = []string{"diff", "-z", "-M", "--name-status", from, "--"}
	default:
		if err := checkRev(from); err != nil {
			return nil, err
		}
		args = []string{"diff", "-z", "-M", "--name-status", from, to, "--"}
	}
	out, err := r.gitEn(ctx, args...)
	if err != nil {
		return nil, err
	}
	return parseRangeNameStatus(out), nil
}

// parseRangeNameStatus reads `--name-status -z` output: "M\0path\0" or "R100\0old\0new\0".
func parseRangeNameStatus(out []byte) []Change {
	changes := []Change{}
	f := strings.Split(string(out), "\x00")
	for i := 0; i < len(f); i++ {
		code := f[i]
		if code == "" || i+1 >= len(f) {
			continue
		}
		c := Change{Path: f[i+1]}
		i++
		switch code[0] {
		case 'A', 'C':
			c.Status = StatusAdded
			if code[0] == 'C' && i+1 < len(f) {
				c.Path = f[i+1]
				i++
			}
		case 'D':
			c.Status = StatusDeleted
		case 'R':
			if i+1 < len(f) {
				c.OrigPath, c.Path = c.Path, f[i+1]
				i++
			}
			c.Status = StatusRenamed
		case 'U':
			c.Status = StatusConflict
		default:
			c.Status = StatusModified
		}
		changes = append(changes, c)
	}
	sort.SliceStable(changes, func(a, b int) bool { return changes[a].Path < changes[b].Path })
	return changes
}

// IntegrateResult is the outcome of a merge, rebase or pull.
type IntegrateResult struct {
	// Status: "ok", "upToDate", "conflicts" (the repository is now mid-merge
	// or mid-rebase), or "localChanges" (refused; Files are in the way).
	Status string   `json:"status"`
	Files  []string `json:"files,omitempty"`
	Output string   `json:"output"`
}

// MergeOptions are the Merge dialog's options.
type MergeOptions struct {
	Branch   string `json:"branch"`
	NoFF     bool   `json:"noFF"`
	FFOnly   bool   `json:"ffOnly"`
	Squash   bool   `json:"squash"`
	NoCommit bool   `json:"noCommit"`
	Message  string `json:"message"`
}

// Merge merges a branch (or any revision) into the current branch.
func (r *Repo) Merge(ctx context.Context, o MergeOptions) (*IntegrateResult, error) {
	if err := checkRev(o.Branch); err != nil {
		return nil, err
	}
	args := []string{"merge", "--no-edit"}
	if o.NoFF {
		args = append(args, "--no-ff")
	}
	if o.FFOnly {
		args = append(args, "--ff-only")
	}
	if o.Squash {
		args = append(args, "--squash")
	}
	if o.NoCommit {
		args = append(args, "--no-commit")
	}
	if strings.TrimSpace(o.Message) != "" {
		args = append(args, "-m", o.Message)
	}
	args = append(args, o.Branch)
	out, err := r.gitEn(ctx, args...)
	return r.integrateResult(ctx, out, err)
}

// RebaseOptions are the Rebase dialog's options.
type RebaseOptions struct {
	Onto      string `json:"onto"`
	Branch    string `json:"branch"` // "" = the current branch; else check this branch out first
	Autostash bool   `json:"autostash"`
}

// Rebase rebases the current branch (or Branch) onto Onto.
func (r *Repo) Rebase(ctx context.Context, o RebaseOptions) (*IntegrateResult, error) {
	if err := checkRev(o.Onto); err != nil {
		return nil, err
	}
	args := []string{"rebase"}
	if o.Autostash {
		args = append(args, "--autostash")
	}
	args = append(args, o.Onto)
	if o.Branch != "" {
		if err := checkRev(o.Branch); err != nil {
			return nil, err
		}
		args = append(args, o.Branch)
	}
	out, err := r.GitWith(ctx, withEnglish("GIT_EDITOR=true"), nil, args...)
	res, rerr := r.integrateResult(ctx, out, err)
	if rerr == nil && o.Branch != "" {
		r.AddRecentBranch(o.Branch)
	}
	return res, rerr
}

// integrateResult classifies the outcome of merge, rebase and pull.
func (r *Repo) integrateResult(ctx context.Context, stdout []byte, err error) (*IntegrateResult, error) {
	text := string(stdout)
	if err == nil {
		status := "ok"
		if strings.Contains(text, "Already up to date") || strings.Contains(text, "is up to date") {
			status = "upToDate"
		}
		return &IntegrateResult{Status: status, Output: strings.TrimSpace(text)}, nil
	}
	if lc := asLocalChanges(err); lc != err {
		return &IntegrateResult{Status: "localChanges", Files: lc.(*LocalChangesError).Files, Output: err.Error()}, nil
	}
	st := r.State()
	if r.HasConflicts(ctx) || st == StateRebasing || (st == StateMerging && strings.Contains(text, "CONFLICT")) {
		return &IntegrateResult{Status: "conflicts", Output: strings.TrimSpace(text + "\n" + err.Error())}, nil
	}
	return nil, err
}
