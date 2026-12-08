package git

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// HistoryOutcome is the result of an operation that can stop halfway
// (cherry-pick, revert, rebase): on conflicts, or at an "edit" step of an
// interactive rebase, the repository is left in that state for the user to
// resolve and continue.
type HistoryOutcome struct {
	Stopped  bool   `json:"stopped"`  // the operation is still in progress
	Conflict bool   `json:"conflict"` // it stopped on conflicts
	State    State  `json:"state"`    // the repository's state afterwards
	Output   string `json:"output"`   // git's messages
}

// ResetMode is how Reset Current Branch moves HEAD.
type ResetMode string

const (
	ResetSoft  ResetMode = "soft"  // keep the index and the working tree
	ResetMixed ResetMode = "mixed" // keep the working tree, reset the index
	ResetHard  ResetMode = "hard"  // discard every local change
	ResetKeep  ResetMode = "keep"  // keep local changes, refuse if they conflict
)

// logCLocale makes git print the English messages the errors here are
// recognised by.
var logCLocale = []string{"LC_ALL=C", "LANGUAGE=C"}

var logStateNames = map[State]string{
	StateMerging: "merge", StateRebasing: "rebase", StateCherryPicking: "cherry-pick",
	StateReverting: "revert", StateBisecting: "bisect",
}

// logRequireClean refuses to start while a merge, rebase… is in progress.
func (r *Repo) logRequireClean() error {
	if st := r.State(); st != StateClean {
		return fmt.Errorf("a %s is in progress; finish or abort it first", logStateNames[st])
	}
	return nil
}

// logLocalChangesError rewrites git's "would be overwritten" refusal into a
// short explanation listing the files.
func logLocalChangesError(action string, err error) error {
	var ge *Error
	if !errors.As(err, &ge) || !strings.Contains(ge.Output, "would be overwritten") {
		return err
	}
	var files []string
	for _, line := range strings.Split(ge.Output, "\n") {
		if strings.HasPrefix(line, "\t") {
			files = append(files, strings.TrimSpace(line))
		}
	}
	msg := action + " would overwrite local changes"
	if len(files) > 0 {
		msg += " in:\n  " + strings.Join(files, "\n  ")
	}
	return errors.New(msg + "\nCommit, shelve or stash them first.")
}

// CheckoutRevision checks out a commit as a detached HEAD.
func (r *Repo) CheckoutRevision(ctx context.Context, rev string) error {
	hash, err := r.resolveLogCommit(ctx, rev)
	if err != nil {
		return err
	}
	if err := r.logRequireClean(); err != nil {
		return err
	}
	if _, err := r.gitWith(ctx, logCLocale, nil, "checkout", "--detach", hash, "--"); err != nil {
		return logLocalChangesError("Checkout", err)
	}
	return nil
}

// CreateBranchAt creates a branch at a revision, optionally switching to it.
func (r *Repo) CreateBranchAt(ctx context.Context, name, rev string, checkout bool) error {
	hash, err := r.resolveLogCommit(ctx, rev)
	if err != nil {
		return err
	}
	if _, err := r.Git(ctx, "check-ref-format", "--branch", name); err != nil || strings.HasPrefix(name, "-") {
		return fmt.Errorf("%q is not a valid branch name", name)
	}
	if _, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", "refs/heads/"+name); err == nil {
		return fmt.Errorf("branch %s already exists", name)
	}
	if checkout {
		if _, err := r.gitWith(ctx, logCLocale, nil, "switch", "-c", name, hash); err != nil {
			return logLocalChangesError("Checkout", err)
		}
		return nil
	}
	_, err = r.Git(ctx, "branch", "--", name, hash)
	return err
}

// CreateTagAt creates a tag at a revision; with a message it is annotated.
func (r *Repo) CreateTagAt(ctx context.Context, name, rev, message string) error {
	hash, err := r.resolveLogCommit(ctx, rev)
	if err != nil {
		return err
	}
	if strings.HasPrefix(name, "-") {
		return fmt.Errorf("%q is not a valid tag name", name)
	}
	if _, err := r.Git(ctx, "check-ref-format", "refs/tags/"+name); err != nil {
		return fmt.Errorf("%q is not a valid tag name", name)
	}
	if _, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", "refs/tags/"+name); err == nil {
		return fmt.Errorf("tag %s already exists", name)
	}
	if strings.TrimSpace(message) == "" {
		_, err = r.Git(ctx, "tag", "--", name, hash)
	} else {
		_, err = r.gitWith(ctx, nil, []byte(message), "tag", "-a", "-F", "-", "--", name, hash)
	}
	return err
}

// logHasMerge reports whether any of the commits has several parents.
func (r *Repo) logHasMerge(ctx context.Context, hashes []string) bool {
	for _, h := range hashes {
		out, err := r.Git(ctx, "rev-list", "--no-walk", "--min-parents=2", h)
		if err == nil && strings.TrimSpace(string(out)) != "" {
			return true
		}
	}
	return false
}

// logSequenceOutcome turns the result of cherry-pick, revert or rebase into an
// outcome: stopping halfway is not an error.
func (r *Repo) logSequenceOutcome(ctx context.Context, out []byte, err error) (*HistoryOutcome, error) {
	st := r.State()
	o := &HistoryOutcome{State: st, Output: strings.TrimSpace(string(out))}
	var ge *Error
	if errors.As(err, &ge) {
		o.Output = strings.TrimSpace(ge.Output)
	}
	if st == StateClean {
		if err != nil {
			return nil, err
		}
		return o, nil
	}
	o.Stopped = true
	if u, _ := r.Git(ctx, "ls-files", "--unmerged"); len(strings.TrimSpace(string(u))) > 0 {
		o.Conflict = true
	}
	return o, nil
}

// logResolveAll resolves every revision to a full commit hash.
func (r *Repo) logResolveAll(ctx context.Context, revs []string) ([]string, error) {
	if len(revs) == 0 {
		return nil, errors.New("no commits selected")
	}
	out := make([]string, len(revs))
	for i, rev := range revs {
		h, err := r.resolveLogCommit(ctx, rev)
		if err != nil {
			return nil, err
		}
		out[i] = h
	}
	return out, nil
}

// CherryPick applies commits onto HEAD. hashes are in Log order (newest
// first); they are applied oldest first. A merge is picked against its
// first parent.
func (r *Repo) CherryPick(ctx context.Context, hashes []string, onLine func(string)) (*HistoryOutcome, error) {
	hs, err := r.logResolveAll(ctx, hashes)
	if err != nil {
		return nil, err
	}
	if err := r.logRequireClean(); err != nil {
		return nil, err
	}
	args := []string{"cherry-pick"}
	if r.logHasMerge(ctx, hs) {
		args = append(args, "-m", "1")
	}
	for i := len(hs) - 1; i >= 0; i-- {
		args = append(args, hs[i])
	}
	out, err := run(ctx, r.Root, append([]string{"GIT_EDITOR=:"}, logCLocale...), nil, onLine, args...)
	if err != nil && r.State() == StateClean {
		return nil, logLocalChangesError("Cherry-pick", err)
	}
	return r.logSequenceOutcome(ctx, out, err)
}

// RevertCommits creates commits undoing the given ones, newest first (Log order).
func (r *Repo) RevertCommits(ctx context.Context, hashes []string, onLine func(string)) (*HistoryOutcome, error) {
	hs, err := r.logResolveAll(ctx, hashes)
	if err != nil {
		return nil, err
	}
	if err := r.logRequireClean(); err != nil {
		return nil, err
	}
	args := []string{"revert", "--no-edit"}
	if r.logHasMerge(ctx, hs) {
		args = append(args, "-m", "1")
	}
	args = append(args, hs...)
	out, err := run(ctx, r.Root, append([]string{"GIT_EDITOR=:"}, logCLocale...), nil, onLine, args...)
	if err != nil && r.State() == StateClean {
		return nil, logLocalChangesError("Revert", err)
	}
	return r.logSequenceOutcome(ctx, out, err)
}

// ResetTo moves the current branch (or detached HEAD) to a commit.
func (r *Repo) ResetTo(ctx context.Context, rev string, mode ResetMode) error {
	hash, err := r.resolveLogCommit(ctx, rev)
	if err != nil {
		return err
	}
	switch mode {
	case ResetSoft, ResetMixed, ResetHard, ResetKeep:
	default:
		return fmt.Errorf("unknown reset mode %q", mode)
	}
	if mode != ResetHard {
		if err := r.logRequireClean(); err != nil {
			return err
		}
	}
	if _, err := r.gitWith(ctx, logCLocale, nil, "reset", "--"+string(mode), hash, "--"); err != nil {
		var ge *Error
		if mode == ResetKeep && errors.As(err, &ge) && strings.Contains(ge.Output, "not uptodate") {
			return errors.New("Reset --keep would overwrite local changes; commit, shelve or stash them first")
		}
		return err
	}
	return nil
}

// PushedInfo says which of the given commits the current branch's upstream
// already has: rewriting them needs a force push.
type PushedInfo struct {
	Upstream string   `json:"upstream"` // e.g. origin/main; "" when none is set
	Pushed   []string `json:"pushed"`   // the given hashes reachable from the upstream
}

// PushedCommits checks which commits are already on the upstream branch.
func (r *Repo) PushedCommits(ctx context.Context, hashes []string) (*PushedInfo, error) {
	info := &PushedInfo{Pushed: []string{}}
	out, err := r.Git(ctx, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
	if err != nil {
		return info, nil
	}
	info.Upstream = strings.TrimSpace(string(out))
	for _, h := range hashes {
		if logCheckRev(h) != nil {
			continue
		}
		if _, err := r.Git(ctx, "merge-base", "--is-ancestor", h, "@{upstream}"); err == nil {
			info.Pushed = append(info.Pushed, h)
		}
	}
	return info, nil
}
