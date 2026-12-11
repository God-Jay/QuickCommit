package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/changes"
	"quickcommit/internal/git"
)

// ChangesService is the local changes API: hunks, rollback, changelists,
// the shelf, patches and message history. The commit itself is
// GitService.Commit.
type ChangesService struct {
	core *Core
}

// LocalChanges is everything the changes tree needs, read together.
type LocalChanges struct {
	Snapshot    *git.Snapshot        `json:"snapshot"`
	Changelists *changes.Changelists `json:"changelists"`
}

// Load reads the status and the changelists matched to it.
func (s *ChangesService) Load(ctx context.Context, root string) (*LocalChanges, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	snap, err := r.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	r.FillChangeTimes(snap.Changes) // for the time filter
	cl, err := changes.Load(r.GitDir, snap.Changes)
	if err != nil {
		return nil, err
	}
	return &LocalChanges{Snapshot: snap, Changelists: cl}, nil
}

// FileDiffHunks is a changed file's two sides plus its hunks.
type FileDiffHunks struct {
	Diff  *git.DiffContent `json:"diff"`
	Hunks *git.FileHunks   `json:"hunks"`
}

// FileHunks returns both sides of a changed file and its hunks, for the
// diff view's checkboxes and rollback buttons.
func (s *ChangesService) FileHunks(ctx context.Context, root string, change git.Change) (*FileDiffHunks, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	d, err := r.FileDiff(ctx, change)
	if err != nil {
		return nil, err
	}
	res := &FileDiffHunks{Diff: d, Hunks: &git.FileHunks{Path: change.Path, Hunks: []git.Hunk{}}}
	if d.Binary || d.TooLarge || d.Submodule {
		return res, nil
	}
	h, err := r.FileHunks(ctx, change)
	if err != nil {
		return nil, err
	}
	res.Hunks = h
	return res, nil
}

func (s *ChangesService) changed(r *git.Repo) {
	emit(EventRepoChanged, RepoEvent{Root: r.Root})
}

// Rollback reverts files to HEAD (see git.Repo.RollbackPaths).
func (s *ChangesService) Rollback(ctx context.Context, root string, paths []string, deleteAdded bool) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.RollbackPaths(ctx, paths, deleteAdded)
}

// RollbackLines reverts the selected hunks and lines of one file.
func (s *ChangesService) RollbackLines(ctx context.Context, root string, sel git.FileSelection) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.RollbackHunks(ctx, sel)
}

// RollbackRange reverts the hunks of path overlapping a range in unified
// diff numbers (for viewers that compute their own diff).
func (s *ChangesService) RollbackRange(ctx context.Context, root, path string, oldStart, oldLines, newStart, newLines int) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.RollbackRange(ctx, path, oldStart, oldLines, newStart, newLines)
}

// AddToVCS stages unversioned files in the real index.
func (s *ChangesService) AddToVCS(ctx context.Context, root string, paths []string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	return r.AddPaths(ctx, paths)
}

// IgnorePaths appends paths (directories ending in "/") to the root .gitignore.
func (s *ChangesService) Ignore(ctx context.Context, root string, paths []string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.IgnorePaths(paths)
}

// Exclude appends paths (directories ending in "/") to .git/info/exclude,
// ignoring them in this clone only.
func (s *ChangesService) Exclude(ctx context.Context, root string, paths []string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.ExcludePaths(ctx, paths)
}

// DeleteWorktreeFiles deletes working-tree files.
func (s *ChangesService) DeleteFiles(ctx context.Context, root string, paths []string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.DeleteWorktreeFiles(paths)
}

// CreatePatch returns a patch of the selected files and lines against HEAD.
func (s *ChangesService) CreatePatch(ctx context.Context, root string, paths []string, partial []git.FileSelection) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	b, err := r.SelectionPatch(ctx, paths, partial)
	return string(b), err
}

// SavePatch asks where to save a patch and writes it. It returns the path,
// or "" when the user cancels.
func (s *ChangesService) SavePatch(ctx context.Context, root, content, name string) (string, error) {
	if _, err := s.core.Repo(ctx, root); err != nil {
		return "", err
	}
	if name == "" {
		name = "changes.patch"
	}
	file, err := application.Get().Dialog.SaveFile().
		SetMessage("Save the patch").
		SetDirectory(root).
		SetFilename(filepath.Base(name)).
		CanCreateDirectories(true).
		PromptForSingleSelection()
	if err != nil || file == "" {
		return "", err
	}
	return file, os.WriteFile(file, []byte(content), 0o644)
}

// CommitMessages returns recent messages: the ones used in the app first,
// then those of the latest commits on HEAD.
func (s *ChangesService) CommitMessages(ctx context.Context, root string) ([]string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	log, _ := r.RecentCommitMessages(ctx, 30)
	return changes.MergeMessages(changes.Messages(r.GitDir), log), nil
}

// ---- changelists ----

func (s *ChangesService) updateLists(ctx context.Context, root string, fn func(*changes.Changelists) error) (*changes.Changelists, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	st, err := r.Status(ctx)
	if err != nil {
		return nil, err
	}
	cl, err := changes.Update(r.GitDir, st, fn)
	if err == nil {
		s.changed(r)
	}
	return cl, err
}

// CreateChangelist adds a list, optionally making it active and moving
// paths into it.
func (s *ChangesService) CreateChangelist(ctx context.Context, root, name, comment string, makeActive bool, paths []string) (*changes.Changelists, error) {
	return s.updateLists(ctx, root, func(cl *changes.Changelists) error {
		id, err := cl.Create(name, comment, makeActive)
		if err != nil {
			return err
		}
		if len(paths) > 0 {
			return cl.Move(paths, id)
		}
		return nil
	})
}

// RenameChangelist changes a list's name and comment.
func (s *ChangesService) RenameChangelist(ctx context.Context, root, id, name, comment string) (*changes.Changelists, error) {
	return s.updateLists(ctx, root, func(cl *changes.Changelists) error { return cl.Rename(id, name, comment) })
}

// DeleteChangelist removes a list; its files move to the active one.
func (s *ChangesService) DeleteChangelist(ctx context.Context, root, id string) (*changes.Changelists, error) {
	return s.updateLists(ctx, root, func(cl *changes.Changelists) error { return cl.Delete(id) })
}

// SetActiveChangelist picks the list new changes go to.
func (s *ChangesService) SetActiveChangelist(ctx context.Context, root, id string) (*changes.Changelists, error) {
	return s.updateLists(ctx, root, func(cl *changes.Changelists) error { return cl.SetActive(id) })
}

// MoveToChangelist assigns files to a list.
func (s *ChangesService) MoveToChangelist(ctx context.Context, root string, paths []string, id string) (*changes.Changelists, error) {
	return s.updateLists(ctx, root, func(cl *changes.Changelists) error { return cl.Move(paths, id) })
}

// ---- shelf ----

// Shelve saves the changes of paths, and the selected lines of partial, to
// the shelf and rolls them back.
func (s *ChangesService) Shelve(ctx context.Context, root string, paths []string, partial []git.FileSelection, name, changelist string) (*changes.Shelf, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer s.changed(r)
	return changes.Shelve(ctx, r, changes.ShelveOptions{Paths: paths, Partial: partial, Name: name, Changelist: changelist})
}

// Shelves lists the shelf, newest first.
func (s *ChangesService) Shelves(ctx context.Context, root string) ([]changes.Shelf, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return changes.ListShelves(r.GitDir)
}

// ShelvedFile returns one shelved file's diff.
func (s *ChangesService) ShelvedFile(ctx context.Context, root, id, path string) (*changes.ShelvedFileView, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return changes.ShelvedFileDiff(ctx, r, id, path)
}

// Unshelve applies shelved files (all when paths is empty) to the working
// tree and, when changelist is set, puts them in that list. On failure the
// shelf is kept and nothing changes.
func (s *ChangesService) Unshelve(ctx context.Context, root, id string, paths []string, changelist string) ([]string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer s.changed(r)
	applied, err := changes.Unshelve(ctx, r, id, paths)
	if len(applied) > 0 && changelist != "" {
		if st, serr := r.Status(ctx); serr == nil {
			if _, cerr := changes.Update(r.GitDir, st, func(cl *changes.Changelists) error { return cl.Move(applied, changelist) }); cerr != nil && err == nil {
				err = cerr
			}
		}
	}
	return applied, err
}

// DeleteShelf removes a shelf entry.
func (s *ChangesService) DeleteShelf(ctx context.Context, root, id string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return changes.DeleteShelf(r.GitDir, id)
}

// RenameShelf changes a shelf entry's description.
func (s *ChangesService) RenameShelf(ctx context.Context, root, id, name string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return changes.RenameShelf(r.GitDir, id, strings.TrimSpace(name))
}

// ShelfPatch returns a whole shelf entry as one patch.
func (s *ChangesService) ShelfPatch(ctx context.Context, root, id string) (string, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	b, err := changes.ShelfPatch(r.GitDir, id)
	return string(b), err
}
