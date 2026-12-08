package main

import (
	"context"

	"quickcommit/internal/git"
)

// ConflictService resolves conflicts and continues or aborts the merge,
// rebase, cherry-pick or revert in progress (M3.3).
type ConflictService struct{ core *Core }

// ConflictList is what the conflicts dialog shows.
type ConflictList struct {
	Sides git.ConflictSides `json:"sides"`
	Files []git.Conflict    `json:"files"`
}

// List returns the conflicted files and what "yours" and "theirs" are.
func (s *ConflictService) List(ctx context.Context, root string) (*ConflictList, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	files, err := r.Conflicts(ctx)
	if err != nil {
		return nil, err
	}
	return &ConflictList{Sides: r.Sides(ctx), Files: files}, nil
}

// AcceptOurs resolves the paths with our version.
func (s *ConflictService) AcceptOurs(ctx context.Context, root string, paths []string) error {
	return s.change(ctx, root, func(r *git.Repo) error { return r.AcceptOurs(ctx, paths) })
}

// AcceptTheirs resolves the paths with their version.
func (s *ConflictService) AcceptTheirs(ctx context.Context, root string, paths []string) error {
	return s.change(ctx, root, func(r *git.Repo) error { return r.AcceptTheirs(ctx, paths) })
}

// MergeInput returns the three versions of a conflicted file, aligned.
func (s *ConflictService) MergeInput(ctx context.Context, root, path string) (*git.MergeInput, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.MergeInput(ctx, path)
}

// Resolve writes the merge tool's result and marks the file resolved.
func (s *ConflictService) Resolve(ctx context.Context, root, path, content string) error {
	return s.change(ctx, root, func(r *git.Repo) error { return r.ResolveConflict(ctx, path, content) })
}

// MergeMessage returns the prepared merge commit message.
func (s *ConflictService) MergeMessage(ctx context.Context, root string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.MergeMessage(ctx)
}

// Continue continues the operation in progress; message is used for a merge
// commit (empty = MERGE_MSG).
func (s *ConflictService) Continue(ctx context.Context, root, message string) error {
	return s.op(ctx, root, "Continuing", func(r *git.Repo, ctx context.Context, progress func(string)) error {
		return r.ContinueOperation(ctx, message, progress)
	})
}

// Abort abandons the operation in progress.
func (s *ConflictService) Abort(ctx context.Context, root string) error {
	return s.op(ctx, root, "Aborting", func(r *git.Repo, ctx context.Context, progress func(string)) error {
		return r.AbortOperation(ctx, progress)
	})
}

// Skip skips the commit a rebase or cherry-pick stopped at.
func (s *ConflictService) Skip(ctx context.Context, root string) error {
	return s.op(ctx, root, "Skipping commit in", func(r *git.Repo, ctx context.Context, progress func(string)) error {
		return r.SkipOperation(ctx, progress)
	})
}

func (s *ConflictService) op(ctx context.Context, root, verb string, fn func(*git.Repo, context.Context, func(string)) error) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	title := verb
	if name := map[git.State]string{git.StateMerging: "merge", git.StateRebasing: "rebase", git.StateCherryPicking: "cherry-pick", git.StateReverting: "revert"}[r.State()]; name != "" {
		title += " " + name
	}
	defer emit(EventRepoChanged, RepoEvent{Root: r.Root})
	return RunOp(ctx, r.Root, title, func(ctx context.Context, progress func(string)) error {
		return fn(r, ctx, progress)
	})
}

func (s *ConflictService) change(ctx context.Context, root string, fn func(*git.Repo) error) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer emit(EventRepoChanged, RepoEvent{Root: r.Root})
	return fn(r)
}
