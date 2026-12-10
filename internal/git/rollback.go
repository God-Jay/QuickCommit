package git

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// RollbackPaths reverts the given changed paths to HEAD.
//
//   - modified and deleted files are restored from HEAD (index included);
//   - a renamed file is moved back: the old path is restored and the new one
//     removed;
//   - an added file is removed from the index, and deleted from disk when
//     deleteAdded is set;
//   - an unversioned file is deleted.
//
// Paths that no longer differ from HEAD are skipped. Conflicted files and
// submodules are refused before anything is changed.
func (r *Repo) RollbackPaths(ctx context.Context, paths []string, deleteAdded bool) error {
	changes, err := r.Status(ctx)
	if err != nil {
		return err
	}
	byPath := make(map[string]Change, len(changes))
	for _, c := range changes {
		byPath[c.Path] = c
	}
	var restore, unstage, remove []string
	for _, p := range paths {
		c, ok := byPath[p]
		if !ok {
			continue
		}
		if !filepath.IsLocal(filepath.FromSlash(p)) {
			return fmt.Errorf("path outside the repository: %q", p)
		}
		switch {
		case c.Status == StatusConflict:
			return fmt.Errorf("%s has unresolved conflicts; resolve them first", p)
		case c.Submodule:
			return fmt.Errorf("%s is a submodule; roll it back from inside the submodule", p)
		}
		switch c.Status {
		case StatusModified, StatusDeleted:
			restore = append(restore, p)
		case StatusRenamed:
			restore = append(restore, c.OrigPath)
			unstage = append(unstage, p)
			remove = append(remove, p)
		case StatusAdded:
			unstage = append(unstage, p)
			if deleteAdded {
				remove = append(remove, p)
			}
		case StatusUntracked:
			remove = append(remove, p)
		}
	}
	if len(unstage) > 0 {
		if _, err := r.gitWith(ctx, nil, nulJoin(unstage), "rm", "--cached", "-q", "-r", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			return err
		}
	}
	if len(restore) > 0 {
		if _, err := r.gitWith(ctx, nil, nulJoin(restore), "checkout", "HEAD", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			return err
		}
	}
	return r.removeWorktreeFiles(remove)
}

// removeWorktreeFiles deletes working-tree files (never directories with content).
func (r *Repo) removeWorktreeFiles(paths []string) error {
	var errs []error
	for _, p := range paths {
		if !filepath.IsLocal(filepath.FromSlash(p)) {
			errs = append(errs, fmt.Errorf("path outside the repository: %q", p))
			continue
		}
		full := filepath.Join(r.Root, filepath.FromSlash(p))
		if err := os.Remove(full); err != nil && !errors.Is(err, fs.ErrNotExist) {
			errs = append(errs, err)
			continue
		}
		r.pruneEmptyDirs(filepath.Dir(full))
	}
	return errors.Join(errs...)
}

// pruneEmptyDirs removes dir and its parents while they are empty, up to the root.
func (r *Repo) pruneEmptyDirs(dir string) {
	for dir != r.Root && strings.HasPrefix(dir, r.Root+string(os.PathSeparator)) {
		if os.Remove(dir) != nil {
			return
		}
		dir = filepath.Dir(dir)
	}
}

// DeleteWorktreeFiles deletes files from the working tree. Tracked files then show
// up as deleted; nothing is staged.
func (r *Repo) DeleteWorktreeFiles(paths []string) error {
	return r.removeWorktreeFiles(paths)
}

// RollbackHunks reverts the selected hunks and lines of one file in the
// working tree. The index is left alone, except when the selection covers a
// whole new or deleted file, which is then rolled back like Rollback does.
func (r *Repo) RollbackHunks(ctx context.Context, sel FileSelection) error {
	c, fh, err := r.freshHunks(ctx, sel.Path)
	if err != nil {
		return err
	}
	if sel.Hash != "" && sel.Hash != fh.Hash {
		return fmt.Errorf("%s %w", sel.Path, ErrDiffChanged)
	}
	patch, full, err := fh.BuildPatch(sel.Hunks, false)
	if err != nil {
		return err
	}
	if patch == nil {
		return nil
	}
	if full && c.Status != StatusModified {
		return r.RollbackPaths(ctx, []string{c.Path}, true)
	}
	if c.Status == StatusDeleted {
		return errors.New("a deleted file can only be restored as a whole")
	}
	if _, err := r.gitWith(ctx, nil, patch, "apply", "-R", "--unidiff-zero", "--whitespace=nowarn", "-"); err != nil {
		return fmt.Errorf("could not roll back the selected lines: %w", err)
	}
	return nil
}

// RollbackRange reverts the hunks of path that overlap a range given in
// unified diff numbers (as in "@@ -oldStart,oldLines +newStart,newLines @@";
// when a count is 0 its start is the line before). A hunk with exactly these
// numbers wins; otherwise every hunk overlapping the working-tree range (or,
// failing that, the HEAD range) is rolled back.
func (r *Repo) RollbackRange(ctx context.Context, path string, oldStart, oldLines, newStart, newLines int) error {
	_, fh, err := r.freshHunks(ctx, path)
	if err != nil {
		return err
	}
	ids := matchHunks(fh.Hunks, oldStart, oldLines, newStart, newLines)
	if len(ids) == 0 {
		return fmt.Errorf("%s: no change at that place any more; refresh and try again", path)
	}
	sel := FileSelection{Path: path}
	for _, id := range ids {
		sel.Hunks = append(sel.Hunks, HunkSelection{ID: id, All: true})
	}
	return r.RollbackHunks(ctx, sel)
}

func matchHunks(hunks []Hunk, oldStart, oldLines, newStart, newLines int) []string {
	for _, h := range hunks {
		if h.OldStart == oldStart && h.OldLines == oldLines && h.NewStart == newStart && h.NewLines == newLines {
			return []string{h.ID}
		}
	}
	span := func(start, n int) (int, int) {
		if n == 0 {
			return start, start // the gap after line start
		}
		return start, start + n - 1
	}
	overlap := func(a0, a1, b0, b1 int) bool { return a0 <= b1 && b0 <= a1 }
	var ids []string
	q0, q1 := span(newStart, newLines)
	for _, h := range hunks {
		h0, h1 := span(h.NewStart, h.NewLines)
		if overlap(q0, q1, h0, h1) {
			ids = append(ids, h.ID)
		}
	}
	if len(ids) > 0 {
		return ids
	}
	q0, q1 = span(oldStart, oldLines)
	for _, h := range hunks {
		h0, h1 := span(h.OldStart, h.OldLines)
		if overlap(q0, q1, h0, h1) {
			ids = append(ids, h.ID)
		}
	}
	return ids
}

// freshHunks reads the current status and diff of one path.
func (r *Repo) freshHunks(ctx context.Context, path string) (Change, *FileHunks, error) {
	changes, err := r.Status(ctx)
	if err != nil {
		return Change{}, nil, err
	}
	for _, c := range changes {
		if c.Path == path {
			if c.Status == StatusConflict {
				return c, nil, fmt.Errorf("%s has unresolved conflicts", path)
			}
			fh, err := r.FileHunks(ctx, c)
			return c, fh, err
		}
	}
	return Change{}, nil, fmt.Errorf("%s has no changes any more", path)
}

// AddPaths stages paths in the real index (Add to VCS).
func (r *Repo) AddPaths(ctx context.Context, paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	_, err := r.gitWith(ctx, nil, nulJoin(paths), "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul")
	return err
}

// IgnorePaths appends the paths to the repository's top-level .gitignore, each
// as an exact, anchored pattern. Directories are given with a trailing "/".
func (r *Repo) IgnorePaths(paths []string) error {
	return appendIgnorePatterns(filepath.Join(r.Root, ".gitignore"), paths)
}

// ExcludePaths is IgnorePaths for .git/info/exclude: ignored in this clone
// only, never committed. Linked worktrees share the main repository's file.
func (r *Repo) ExcludePaths(ctx context.Context, paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	out, err := r.Git(ctx, "rev-parse", "--git-path", "info/exclude")
	if err != nil {
		return err
	}
	file := strings.TrimSpace(string(out))
	if !filepath.IsAbs(file) {
		file = filepath.Join(r.Root, file)
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	return appendIgnorePatterns(file, paths)
}

// appendIgnorePatterns adds the paths to an ignore file (patterns relative to
// the working tree root), skipping ones already there.
func appendIgnorePatterns(file string, paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	old, err := os.ReadFile(file)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	existing := map[string]bool{}
	for _, l := range strings.Split(string(old), "\n") {
		existing[strings.TrimRight(l, "\r")] = true
	}
	var b strings.Builder
	if len(old) > 0 && old[len(old)-1] != '\n' {
		b.WriteByte('\n')
	}
	added := 0
	for _, p := range paths {
		dir := strings.HasSuffix(p, "/")
		clean := strings.TrimSuffix(p, "/")
		if clean == "" || !filepath.IsLocal(filepath.FromSlash(clean)) {
			return fmt.Errorf("cannot ignore %q", p)
		}
		pat := "/" + GitignorePattern(clean)
		if dir {
			pat += "/"
		}
		if existing[pat] {
			continue
		}
		existing[pat] = true
		b.WriteString(pat)
		b.WriteByte('\n')
		added++
	}
	if added == 0 {
		return nil
	}
	f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(b.String()); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// GitignorePattern escapes a path so .gitignore matches it literally.
func GitignorePattern(path string) string {
	var b strings.Builder
	for i, ch := range path {
		switch ch {
		case '*', '?', '[', ']', '\\':
			b.WriteByte('\\')
		case '#', '!':
			if i == 0 {
				b.WriteByte('\\')
			}
		}
		b.WriteRune(ch)
	}
	s := b.String()
	// Trailing spaces are dropped by git unless escaped.
	if trimmed := strings.TrimRight(s, " "); len(trimmed) < len(s) {
		s = trimmed + strings.Repeat("\\ ", len(s)-len(trimmed))
	}
	return s
}

// RecentCommitMessages returns the full messages of the newest commits on HEAD,
// newest first, without duplicates.
func (r *Repo) RecentCommitMessages(ctx context.Context, n int) ([]string, error) {
	if !r.HasHead(ctx) {
		return nil, nil
	}
	out, err := r.Git(ctx, "log", fmt.Sprintf("-%d", n), "--format=%B%x00", "HEAD")
	if err != nil {
		return nil, err
	}
	var msgs []string
	seen := map[string]bool{}
	for _, m := range strings.Split(string(out), "\x00") {
		m = strings.TrimSpace(m)
		if m != "" && !seen[m] {
			seen[m] = true
			msgs = append(msgs, m)
		}
	}
	return msgs, nil
}
