package main

import (
	"context"
	"errors"

	"quickcommit/internal/git"
)

// BranchService is the branch popup and its dialogs: checkout, new branch,
// rename, delete, upstream, merge, rebase, compare, tags (M2.3, M2.5).
// Network operations on branches (push, delete on a remote) are on
// RemoteService.
type BranchService struct{ core *Core }

// CheckoutOutcome reports a checkout or new-branch operation.
type CheckoutOutcome struct {
	// Status: "ok"; "localChanges" (refused, Files are in the way: offer
	// Smart or Force checkout); "conflicts" (checked out, but restoring the
	// stashed local changes conflicted; the stash is kept as Stash).
	Status string   `json:"status"`
	Files  []string `json:"files"`
	Branch string   `json:"branch"`
	Stash  string   `json:"stash"`
}

// DeleteOutcome reports a branch deletion.
type DeleteOutcome struct {
	// NotMerged: nothing was deleted because the branch has commits not on
	// HEAD (listed in Commits); delete again with force to lose them.
	NotMerged bool             `json:"notMerged"`
	Commits   []git.CommitInfo `json:"commits"`
}

func (s *BranchService) changed(r *git.Repo) { emit(EventRepoChanged, RepoEvent{Root: r.Root}) }

// List returns local and remote branches, tags, recent and favourite branches.
func (s *BranchService) List(ctx context.Context, root string) (*git.BranchList, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.ListBranches(ctx)
}

// ValidateBranchName returns why name can't be a new branch, or "".
func (s *BranchService) ValidateBranchName(ctx context.Context, root, name string) string {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err.Error()
	}
	if err := r.ValidateBranchName(ctx, name); err != nil {
		return err.Error()
	}
	return ""
}

// ValidateTagName returns why name can't be a new tag, or "".
func (s *BranchService) ValidateTagName(ctx context.Context, root, name string) string {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err.Error()
	}
	if err := r.ValidateTagName(ctx, name); err != nil {
		return err.Error()
	}
	return ""
}

// RefExists reports whether a full ref (refs/heads/x, refs/tags/v1) exists.
func (s *BranchService) RefExists(ctx context.Context, root, ref string) (bool, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return false, err
	}
	return r.RefExists(ctx, ref), nil
}

// ResolveCommit returns the full hash of a revision, or an error if it isn't one.
func (s *BranchService) ResolveCommit(ctx context.Context, root, rev string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.ResolveCommit(ctx, rev)
}

func checkoutOutcome(res *git.CheckoutResult, err error) (*CheckoutOutcome, error) {
	var lc *git.LocalChangesError
	if errors.As(err, &lc) {
		return &CheckoutOutcome{Status: "localChanges", Files: lc.Files}, nil
	}
	if err != nil {
		return nil, err
	}
	out := &CheckoutOutcome{Status: "ok", Files: []string{}}
	if res != nil {
		out.Branch, out.Stash = res.Branch, res.Stash
		if res.Conflicts {
			out.Status = "conflicts"
		}
	}
	return out, nil
}

// NewBranch creates a branch and optionally checks it out.
func (s *BranchService) NewBranch(ctx context.Context, root string, opts git.NewBranchOptions) (*CheckoutOutcome, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	err = r.CreateBranch(ctx, opts)
	defer s.changed(r)
	out, err := checkoutOutcome(nil, err)
	if out != nil && out.Status == "ok" && opts.Checkout {
		out.Branch = opts.Name
	}
	return out, err
}

// Checkout switches branches. mode is "" (refuse over local changes),
// "smart" (stash, checkout, unstash) or "force" (discard local changes).
func (s *BranchService) Checkout(ctx context.Context, root string, req git.CheckoutRequest, mode git.CheckoutMode) (*CheckoutOutcome, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer s.changed(r)
	return checkoutOutcome(r.Checkout(ctx, req, mode))
}

// Rename renames a local branch.
func (s *BranchService) Rename(ctx context.Context, root, from, to string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.RenameBranch(ctx, from, to)
}

// Delete deletes a local branch. Without force an unmerged branch is kept
// and reported with its unmerged commits.
func (s *BranchService) Delete(ctx context.Context, root, name string, force bool) (*DeleteOutcome, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	err = r.DeleteBranch(ctx, name, force)
	if errors.Is(err, git.ErrNotMerged) {
		commits, cerr := r.UnmergedCommits(ctx, name, 50)
		if cerr != nil {
			return nil, cerr
		}
		return &DeleteOutcome{NotMerged: true, Commits: commits}, nil
	}
	if err != nil {
		return nil, err
	}
	s.changed(r)
	return &DeleteOutcome{Commits: []git.CommitInfo{}}, nil
}

// SetUpstream makes branch track upstream (e.g. origin/main).
func (s *BranchService) SetUpstream(ctx context.Context, root, branch, upstream string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.SetUpstream(ctx, branch, upstream)
}

// UnsetUpstream stops branch tracking anything.
func (s *BranchService) UnsetUpstream(ctx context.Context, root, branch string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.UnsetUpstream(ctx, branch)
}

// SetFavorite stars or unstars a branch (full ref name).
func (s *BranchService) SetFavorite(ctx context.Context, root, ref string, favorite bool) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	return r.SetFavoriteBranch(ref, favorite)
}

// Merge merges a branch into the current one.
func (s *BranchService) Merge(ctx context.Context, root string, opts git.MergeOptions) (*git.IntegrateResult, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer s.changed(r)
	var res *git.IntegrateResult
	err = RunOp(ctx, r.Root, "Merging "+opts.Branch, func(ctx context.Context, progress func(string)) error {
		var err error
		res, err = r.Merge(ctx, opts)
		return err
	})
	return res, err
}

// Rebase rebases the current branch (or opts.Branch) onto opts.Onto.
func (s *BranchService) Rebase(ctx context.Context, root string, opts git.RebaseOptions) (*git.IntegrateResult, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer s.changed(r)
	var res *git.IntegrateResult
	err = RunOp(ctx, r.Root, "Rebasing onto "+opts.Onto, func(ctx context.Context, progress func(string)) error {
		var err error
		res, err = r.Rebase(ctx, opts)
		return err
	})
	return res, err
}

// Compare lists the commits only on each side and the files that differ
// between base and other.
func (s *BranchService) Compare(ctx context.Context, root, base, other string) (*git.BranchComparison, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.CompareBranches(ctx, base, other)
}

// Changes lists the files that differ between two revisions; to may be
// "WORKTREE", from "" means the empty tree (a root commit).
func (s *BranchService) Changes(ctx context.Context, root, from, to string) ([]git.Change, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.RangeChanges(ctx, from, to)
}

// CreateTag creates a tag (annotated when opts.Message is set).
func (s *BranchService) CreateTag(ctx context.Context, root string, opts git.TagOptions) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.CreateTag(ctx, opts)
}

// DeleteTag deletes a local tag.
func (s *BranchService) DeleteTag(ctx context.Context, root, name string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.DeleteTag(ctx, name)
}
