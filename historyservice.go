package main

import (
	"context"

	"quickcommit/internal/git"
)

// HistoryService backs Show History, Show History for Selection and Annotate.
type HistoryService struct{ core *Core }

// FileHistory lists the commits that changed a file (following renames) or
// a directory ("" for the whole repository), newest first, a page at a time.
func (s *HistoryService) FileHistory(ctx context.Context, root, path string, skip, limit int) (*git.PathHistory, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 5000 {
		limit = 500
	}
	return r.HistoryOfPath(ctx, path, skip, limit)
}

// CommitChanges lists the files a commit changed under path ("" for all),
// compared with its first parent.
func (s *HistoryService) CommitChanges(ctx context.Context, root, hash, path string) ([]git.PathChange, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.PathChangesInCommit(ctx, hash, path)
}

// LineHistory lists the commits that changed lines start..end (1-based, of
// the working-tree file), each with the diff of those lines.
func (s *HistoryService) LineHistory(ctx context.Context, root, path string, start, end int) ([]git.LineRevision, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.HistoryOfLines(ctx, path, start, end, 300)
}

// Blame annotates a file at a revision ("WORKTREE" for the file on disk).
func (s *HistoryService) Blame(ctx context.Context, root, rev, path string) (*git.Blame, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.BlameFile(ctx, rev, path)
}
