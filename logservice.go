package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/git"
)

// LogService backs the Git tool window's Log: graph queries, commit
// details and the history operations of its context menu.
type LogService struct {
	core *Core

	mu     sync.Mutex
	caches map[string]*git.LogCache // by root
}

func NewLogService(core *Core) *LogService {
	return &LogService{core: core, caches: map[string]*git.LogCache{}}
}

func (s *LogService) cache(root string) *git.LogCache {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.caches[root]
	if c == nil {
		c = &git.LogCache{}
		s.caches[root] = c
	}
	return c
}

// ErrQueryExpired tells the frontend to run its query again.
var ErrQueryExpired = git.ErrLogQueryExpired

// Query computes (or reuses) the rows matching a filter. Read them with Page.
func (s *LogService) Query(ctx context.Context, root string, filter git.LogFilter) (*git.LogQueryResult, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	q, err := s.cache(r.Root).Query(ctx, r, filter)
	if err != nil {
		return nil, err
	}
	res := q.Info()
	return &res, nil
}

// Page returns rows [offset, offset+limit) of a query.
func (s *LogService) Page(ctx context.Context, root, id string, offset, limit int) ([]git.LogRow, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	q := s.cache(r.Root).Get(id)
	if q == nil {
		return nil, ErrQueryExpired
	}
	if limit <= 0 || limit > 2000 {
		limit = 500
	}
	return q.Page(ctx, r, offset, limit)
}

// GraphHover lists the rows to highlight while the mouse is over a graph
// element (a node, or an edge from row up to row down); empty when clicking
// it would do nothing.
func (s *LogService) GraphHover(ctx context.Context, root, id string, target git.GraphTarget) ([]int, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	q := s.cache(r.Root).Get(id)
	if q == nil {
		return nil, ErrQueryExpired
	}
	return q.GraphHover(id, target)
}

// GraphClick collapses the linear branch fragment around a graph element
// into a dotted edge, or expands a dotted edge. clicked is the row clicked in.
func (s *LogService) GraphClick(ctx context.Context, root, id string, clicked int, target git.GraphTarget) (*git.GraphClickResult, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	c := s.cache(r.Root)
	q := c.Get(id)
	if q == nil {
		return nil, ErrQueryExpired
	}
	return c.GraphClick(q, id, clicked, target)
}

// IndexOf returns the row of a commit (full or abbreviated hash) in a query, or -1.
func (s *LogService) IndexOf(ctx context.Context, root, id, hash string) (int, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return -1, err
	}
	q := s.cache(r.Root).Get(id)
	if q == nil {
		return -1, ErrQueryExpired
	}
	return q.IndexOf(hash), nil
}

// Details reads a commit's message, people, dates and changed files.
func (s *LogService) Details(ctx context.Context, root, hash string) (*git.CommitDetail, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.CommitDetails(ctx, hash)
}

// LogContaining lists the branches and tags that contain a commit.
type LogContaining struct {
	Branches []string `json:"branches"`
	Tags     []string `json:"tags"`
}

// ContainedIn lists the branches and tags containing a commit (slow on big repositories: load lazily).
func (s *LogService) ContainedIn(ctx context.Context, root, hash string) (*LogContaining, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	b, t, err := r.RefsContaining(ctx, hash)
	if err != nil {
		return nil, err
	}
	return &LogContaining{Branches: b, Tags: t}, nil
}

// ChangedFiles lists files that differ between two revisions; to may be
// "WORKTREE", from "" means to is a root commit.
func (s *LogService) ChangedFiles(ctx context.Context, root, from, to string) ([]git.CommitFileChange, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.ChangedFilesBetween(ctx, from, to)
}

// RepositoryFiles lists every file of the repository at a revision.
func (s *LogService) RepositoryFiles(ctx context.Context, root, rev string) ([]string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.FilesAtRevision(ctx, rev)
}

// Favorites returns the starred branches.
func (s *LogService) Favorites(ctx context.Context, root string) ([]string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.FavoriteBranches(), nil
}

// SetFavorite stars or unstars a branch.
func (s *LogService) SetFavorite(ctx context.Context, root, branch string, on bool) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	return r.SetFavoriteBranch(branch, on)
}

// Pushed says which of the commits the current branch's upstream has already.
func (s *LogService) Pushed(ctx context.Context, root string, hashes []string) (*git.PushedInfo, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.PushedCommits(ctx, hashes)
}

// ---- operations ----------------------------------------------------------

// changed tells every window that the repository changed (the watcher would
// too, a little later).
func (s *LogService) changed(r *git.Repo) {
	emit(EventRepoChanged, RepoEvent{Root: r.Root})
}

// CheckoutRevision checks a commit out as a detached HEAD.
func (s *LogService) CheckoutRevision(ctx context.Context, root, hash string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.CheckoutRevision(ctx, hash)
}

// CreateBranch creates a branch at a commit, optionally checking it out.
func (s *LogService) CreateBranch(ctx context.Context, root, name, hash string, checkout bool) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.CreateBranchAt(ctx, name, hash, checkout)
}

// CreateTag tags a commit; a message makes an annotated tag.
func (s *LogService) CreateTag(ctx context.Context, root, name, hash, message string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.CreateTagAt(ctx, name, hash, message)
}

// runHistoryOp runs a history operation as a cancellable op with progress.
func (s *LogService) runHistoryOp(ctx context.Context, root, title string, fn func(ctx context.Context, r *git.Repo, progress func(string)) (*git.HistoryOutcome, error)) (*git.HistoryOutcome, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer s.changed(r)
	var out *git.HistoryOutcome
	err = RunOp(ctx, r.Root, title, func(ctx context.Context, progress func(string)) error {
		var err error
		out, err = fn(ctx, r, progress)
		return err
	})
	return out, err
}

// CherryPick applies commits (Log order, newest first) onto HEAD.
func (s *LogService) CherryPick(ctx context.Context, root string, hashes []string) (*git.HistoryOutcome, error) {
	return s.runHistoryOp(ctx, root, "Cherry-picking", func(ctx context.Context, r *git.Repo, p func(string)) (*git.HistoryOutcome, error) {
		return r.CherryPick(ctx, hashes, p)
	})
}

// Revert creates commits undoing the given ones.
func (s *LogService) Revert(ctx context.Context, root string, hashes []string) (*git.HistoryOutcome, error) {
	return s.runHistoryOp(ctx, root, "Reverting", func(ctx context.Context, r *git.Repo, p func(string)) (*git.HistoryOutcome, error) {
		return r.RevertCommits(ctx, hashes, p)
	})
}

// Reset moves the current branch to a commit.
func (s *LogService) Reset(ctx context.Context, root, hash string, mode git.ResetMode) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.ResetTo(ctx, hash, mode)
}

// RebasePlan lists the commits an interactive rebase from hash would rewrite.
func (s *LogService) RebasePlan(ctx context.Context, root, hash string) (*git.RebasePlan, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.RebasePlanFrom(ctx, hash)
}

// Rebase runs an interactive rebase planned with RebasePlan.
func (s *LogService) Rebase(ctx context.Context, root, base, head string, entries []git.RebaseEntry) (*git.HistoryOutcome, error) {
	return s.runHistoryOp(ctx, root, "Rebasing", func(ctx context.Context, r *git.Repo, p func(string)) (*git.HistoryOutcome, error) {
		return r.InteractiveRebase(ctx, base, head, entries, p)
	})
}

// EditMessage rewords a commit (HEAD by amend, older ones by rebase).
func (s *LogService) EditMessage(ctx context.Context, root, hash, message string) (*git.HistoryOutcome, error) {
	return s.runHistoryOp(ctx, root, "Editing commit message", func(ctx context.Context, r *git.Repo, p func(string)) (*git.HistoryOutcome, error) {
		return r.EditCommitMessage(ctx, hash, message, p)
	})
}

// Squash melds commits into the oldest of them; message "" keeps its message (fixup).
func (s *LogService) Squash(ctx context.Context, root string, hashes []string, message string) (*git.HistoryOutcome, error) {
	return s.runHistoryOp(ctx, root, "Squashing commits", func(ctx context.Context, r *git.Repo, p func(string)) (*git.HistoryOutcome, error) {
		return r.SquashCommits(ctx, hashes, message, p)
	})
}

// Drop removes commits from the current branch.
func (s *LogService) Drop(ctx context.Context, root string, hashes []string) (*git.HistoryOutcome, error) {
	return s.runHistoryOp(ctx, root, "Dropping commits", func(ctx context.Context, r *git.Repo, p func(string)) (*git.HistoryOutcome, error) {
		return r.DropCommits(ctx, hashes, p)
	})
}

// Patch returns the commits as a patch series (`git format-patch --stdout`), oldest first.
func (s *LogService) Patch(ctx context.Context, root string, hashes []string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.CommitPatch(ctx, hashes)
}

// SavePatch asks where to save the patch and writes it. It returns the
// file's path, or "" when cancelled.
func (s *LogService) SavePatch(ctx context.Context, root string, hashes []string, suggestedName string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	patch, err := r.CommitPatch(ctx, hashes)
	if err != nil {
		return "", err
	}
	app := application.Get()
	if app == nil {
		return "", errors.New("no window to ask in")
	}
	if suggestedName == "" {
		suggestedName = "changes.patch"
	}
	path, err := app.Dialog.SaveFile().
		SetMessage("Save the patch").
		SetFilename(suggestedName).
		CanCreateDirectories(true).
		PromptForSingleSelection()
	if err != nil || path == "" {
		return "", err
	}
	if err := os.WriteFile(path, []byte(patch), 0o644); err != nil {
		return "", fmt.Errorf("save patch: %w", err)
	}
	return path, nil
}
