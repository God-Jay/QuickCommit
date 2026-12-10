package main

import (
	"context"
	"fmt"

	"quickcommit/internal/changes"
	"quickcommit/internal/git"
)

// GitService runs git operations on a project, named by its root.
type GitService struct {
	core *Core
	// printCommits prints git's summary after a commit, for the terminal
	// that launched the commit-only mode.
	printCommits bool
}

// Snapshot returns the branch and the changed files.
func (s *GitService) Snapshot(ctx context.Context, root string) (*git.Snapshot, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.Snapshot(ctx)
}

// FileDiff returns both sides of one changed file.
func (s *GitService) FileDiff(ctx context.Context, root string, change git.Change) (*git.DiffContent, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.FileDiff(ctx, change)
}

// LastCommitMessage returns HEAD's message, to prefill an amend.
func (s *GitService) LastCommitMessage(ctx context.Context, root string) (string, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.LastCommitMessage(ctx)
}

// CommitIdentity is the author commits are made as (user.name, user.email).
func (s *GitService) CommitIdentity(ctx context.Context, root string) (*git.Identity, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.CommitIdentity(ctx), nil
}

// Commit commits the checked files, and the selected hunks and lines of
// partially checked ones. The message joins the message history.
func (s *GitService) Commit(ctx context.Context, root string, opts git.CommitOptions) (*git.CommitResult, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	res, err := r.Commit(ctx, opts)
	if err != nil {
		return nil, err
	}
	if err := changes.RememberMessage(r.GitDir, opts.Message); err != nil && res.Warning == "" {
		res.Warning = "could not save the message history: " + err.Error()
	}
	if s.printCommits {
		fmt.Println(res.Output)
		if res.Warning != "" {
			fmt.Println("warning:", res.Warning)
		}
	}
	emit(EventRepoChanged, RepoEvent{Root: r.Root})
	return res, nil
}

// Log returns the newest commits of all branches.
func (s *GitService) Log(ctx context.Context, root string, limit int) ([]git.CommitInfo, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 5000 {
		limit = 500
	}
	return r.Log(ctx, limit, true)
}

// Branches lists local and remote-tracking branches.
func (s *GitService) Branches(ctx context.Context, root string) ([]git.BranchRef, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.Branches(ctx)
}

// FileAt reads path at a revision (hash, branch, tag, "HEAD~1", or
// "WORKTREE" for the file on disk). Used by every revision diff and viewer.
func (s *GitService) FileAt(ctx context.Context, root, rev, path string) (*git.FileContent, error) {
	r, err := s.core.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.FileAt(ctx, rev, path)
}
