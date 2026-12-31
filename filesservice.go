package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"quickcommit/internal/git"
)

// FilesService backs the Project tool window and the read-only file viewer:
// the file list, change markers, Find in Files and comparisons.
type FilesService struct{ core *Core }

// ListFiles returns tracked files and untracked files that aren't ignored,
// plus, with ignoredDotDirs, the files in ignored folders named ".…".
func (s *FilesService) ListFiles(ctx context.Context, root string, ignoredDotDirs bool) (*git.ProjectFiles, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.ListProjectFiles(ctx, ignoredDotDirs)
}

// ChangedSince lists the files of the Project view (as ListFiles) changed on
// disk (modified, created or deleted) at or after since, in Unix ms.
func (s *FilesService) ChangedSince(ctx context.Context, root string, since int64, ignoredDotDirs bool) ([]string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	pf, err := r.ListProjectFiles(ctx, ignoredDotDirs)
	if err != nil {
		return nil, err
	}
	return r.PathsChangedSince(pf.Files, since), nil
}

// IsDirectory reports whether path is a directory (on disk, or at HEAD when deleted).
func (s *FilesService) IsDirectory(ctx context.Context, root, path string) (bool, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return false, err
	}
	return r.IsDirectory(ctx, path)
}

// LineChanges returns the changed line ranges of a working-tree file versus
// HEAD, for the viewer's change markers.
func (s *FilesService) LineChanges(ctx context.Context, root, path string) ([]git.GutterChange, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.WorktreeLineChanges(ctx, path)
}

// Image returns an image of the repository at rev ("WORKTREE" for the file on
// disk) as a data: URL, for images in the Markdown preview.
func (s *FilesService) Image(ctx context.Context, root, rev, path string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.ImageAt(ctx, rev, path)
}

// Find searches the working tree (ripgrep when installed, else git grep).
// Cancelling the call stops the search.
func (s *FilesService) Find(ctx context.Context, root string, opts git.FindOptions) (*git.FindResult, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	if opts.MaxResults <= 0 || opts.MaxResults > 10000 {
		opts.MaxResults = 2000
	}
	return r.FindInFiles(ctx, opts)
}

// Refs lists branches and tags to compare with.
func (s *FilesService) Refs(ctx context.Context, root string) ([]git.RefChoice, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.RefChoices(ctx)
}

// ResolveRevision returns the full hash of a commit-ish, or an error if
// there is no such commit.
func (s *FilesService) ResolveRevision(ctx context.Context, root, rev string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.ResolveCommitish(ctx, rev)
}

// ChangedFiles lists the files under path ("" for all) that differ between
// two revisions; to may be "WORKTREE".
func (s *FilesService) ChangedFiles(ctx context.Context, root, from, to, path string) ([]git.PathChange, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.PathChangesBetween(ctx, from, to, path)
}

// CompareRefs lists the files that differ between two refs (A...B when
// threeDot, else A..B) and the revision to diff them from.
func (s *FilesService) CompareRefs(ctx context.Context, root, a, b string, threeDot bool) (*git.RefComparison, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.CompareRefs(ctx, a, b, threeDot)
}

// Reveal shows a file in the system file manager (Finder, Explorer, or the
// containing folder elsewhere).
func (s *FilesService) Reveal(ctx context.Context, root, path string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	full := r.Root
	if path != "" {
		if !filepath.IsLocal(filepath.FromSlash(path)) {
			return fmt.Errorf("path outside the repository: %q", path)
		}
		full = filepath.Join(r.Root, filepath.FromSlash(path))
	}
	info, err := os.Stat(full)
	if err != nil {
		return fmt.Errorf("%s is not on disk", path)
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", "-R", full)
	case "windows":
		cmd = exec.Command("explorer", "/select,"+full)
	default:
		dir := full
		if !info.IsDir() {
			dir = filepath.Dir(full)
		}
		cmd = exec.Command("xdg-open", dir)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait() // explorer exits non-zero even when it works
	return nil
}

// OpenFolder opens a project's folder in the system file manager, showing
// what is in it (Reveal shows it selected in its parent).
func (s *FilesService) OpenFolder(ctx context.Context, root string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	if _, err := os.Stat(r.Root); err != nil {
		return fmt.Errorf("%s is not on disk", r.Root)
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", r.Root)
	case "windows":
		cmd = exec.Command("explorer", r.Root)
	default:
		cmd = exec.Command("xdg-open", r.Root)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait() // explorer exits non-zero even when it works
	return nil
}
