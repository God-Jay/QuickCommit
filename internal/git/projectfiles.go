package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// ProjectFiles is what the Project tool window shows: every tracked file
// plus the untracked ones that are not ignored.
type ProjectFiles struct {
	Files      []string `json:"files"`      // sorted, forward slashes, relative to the root
	Submodules []string `json:"submodules"` // submodules and nested repositories (no content to view)
	// IgnoredDirs are the ignored folders whose name starts with ".", when
	// asked for; their files are in Files and nested repositories in Submodules.
	IgnoredDirs []string `json:"ignoredDirs"`
	// IgnoredTruncated says that only the first MaxIgnoredFiles of them are listed.
	IgnoredTruncated bool `json:"ignoredTruncated"`
	// TrackedDotDirs are the folders whose name starts with "." that hold
	// tracked files (.github), sorted: shown even when "." folders are hidden.
	TrackedDotDirs []string `json:"trackedDotDirs"`
}

// MaxIgnoredFiles caps the files listed from ignored "." folders (a .venv
// or .gradle can hold far more than a tree needs).
const MaxIgnoredFiles = 20000

// ListProjectFiles lists tracked files (`git ls-files --cached`) and
// untracked files that are not ignored (`git ls-files --others
// --exclude-standard`). With ignoredDotDirs it also lists what is in
// ignored folders whose name starts with "." (.idea, .vscode, .venv…).
func (r *Repo) ListProjectFiles(ctx context.Context, ignoredDotDirs bool) (*ProjectFiles, error) {
	tracked, err := r.Git(ctx, "ls-files", "-z", "--cached", "--stage")
	if err != nil {
		return nil, err
	}
	others, err := r.Git(ctx, "ls-files", "-z", "--others", "--exclude-standard")
	if err != nil {
		return nil, err
	}
	gone, err := r.addedThenDeleted(ctx)
	if err != nil {
		return nil, err
	}
	pf := &ProjectFiles{Files: []string{}, Submodules: []string{}, IgnoredDirs: []string{}, TrackedDotDirs: []string{}}
	seen := map[string]bool{}
	dotDirs := map[string]bool{}
	for _, entry := range bytes.Split(tracked, []byte{0}) {
		// <mode> <object> <stage>\t<path>
		meta, path, ok := strings.Cut(string(entry), "\t")
		if !ok || path == "" || seen[path] || gone[path] {
			continue
		}
		seen[path] = true
		// Every "." folder on the way to the file holds a tracked file.
		for i := strings.IndexByte(path, '/'); i >= 0; {
			dir := path[:i]
			if strings.HasPrefix(dir[strings.LastIndexByte(dir, '/')+1:], ".") {
				dotDirs[dir] = true
			}
			next := strings.IndexByte(path[i+1:], '/')
			if next < 0 {
				break
			}
			i += 1 + next
		}
		if strings.HasPrefix(meta, "160000 ") {
			pf.Submodules = append(pf.Submodules, path)
			continue
		}
		pf.Files = append(pf.Files, path)
	}
	for dir := range dotDirs {
		pf.TrackedDotDirs = append(pf.TrackedDotDirs, dir)
	}
	sort.Strings(pf.TrackedDotDirs)
	addOthers := func(out []byte, limit int) (truncated bool) {
		n := 0
		for _, entry := range bytes.Split(out, []byte{0}) {
			path := string(entry)
			if path == "" || seen[path] {
				continue
			}
			if dir, ok := strings.CutSuffix(path, "/"); ok {
				seen[path] = true
				pf.Submodules = append(pf.Submodules, dir) // an untracked nested repository
				continue
			}
			if limit > 0 && n >= limit {
				return true
			}
			seen[path] = true
			pf.Files = append(pf.Files, path)
			n++
		}
		return false
	}
	addOthers(others, 0)
	if ignoredDotDirs {
		if err := r.addIgnoredDotDirs(ctx, pf, addOthers); err != nil {
			return nil, err
		}
	}
	sort.Strings(pf.Files)
	sort.Strings(pf.Submodules)
	return pf, nil
}

// addedThenDeleted returns the index entries that are gone from disk and
// not in HEAD (added to the index, then deleted): nothing of them is left
// to show, as Status leaves them out of the changes. Deleted files that are
// in HEAD stay listed, shown as deleted.
func (r *Repo) addedThenDeleted(ctx context.Context) (map[string]bool, error) {
	deleted, err := r.Git(ctx, "ls-files", "-z", "--deleted")
	if err != nil {
		return nil, err
	}
	gone := map[string]bool{}
	for _, entry := range bytes.Split(deleted, []byte{0}) {
		if len(entry) > 0 {
			gone[string(entry)] = true
		}
	}
	if len(gone) == 0 || !r.HasHead(ctx) {
		return gone, nil // without commits every index entry is an addition
	}
	// Index entries not in HEAD (renames are off: a rename's new path is an addition).
	added, err := r.Git(ctx, "diff-index", "-z", "--cached", "--name-only", "--no-renames", "--diff-filter=AC", "HEAD")
	if err != nil {
		return nil, err
	}
	isAdded := map[string]bool{}
	for _, entry := range bytes.Split(added, []byte{0}) {
		if len(entry) > 0 {
			isAdded[string(entry)] = true
		}
	}
	for path := range gone {
		if !isAdded[path] {
			delete(gone, path)
		}
	}
	return gone, nil
}

// addIgnoredDotDirs finds the topmost ignored directories named ".…" and
// lists the files in them.
func (r *Repo) addIgnoredDotDirs(ctx context.Context, pf *ProjectFiles, add func([]byte, int) bool) error {
	out, err := r.Git(ctx, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory")
	if err != nil {
		return err
	}
	args := []string{"ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--"}
	for _, entry := range bytes.Split(out, []byte{0}) {
		dir, ok := strings.CutSuffix(string(entry), "/")
		if !ok || !strings.HasPrefix(dir[strings.LastIndex(dir, "/")+1:], ".") {
			continue
		}
		pf.IgnoredDirs = append(pf.IgnoredDirs, dir)
		args = append(args, dir+"/") // pathspecs are literal (GIT_LITERAL_PATHSPECS)
	}
	if len(pf.IgnoredDirs) == 0 {
		return nil
	}
	sort.Strings(pf.IgnoredDirs)
	files, err := r.Git(ctx, args...)
	if err != nil {
		return err
	}
	pf.IgnoredTruncated = add(files, MaxIgnoredFiles)
	return nil
}

// IsDirectory reports whether path is a directory in the working tree, or
// (when it is gone from disk) a tree at HEAD. "" is the root.
func (r *Repo) IsDirectory(ctx context.Context, path string) (bool, error) {
	if path == "" {
		return true, nil
	}
	if !filepath.IsLocal(filepath.FromSlash(path)) {
		return false, fmt.Errorf("path outside the repository: %q", path)
	}
	info, err := os.Lstat(filepath.Join(r.Root, filepath.FromSlash(path)))
	if err == nil {
		return info.IsDir(), nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	out, err := r.Git(ctx, "cat-file", "-t", "HEAD:"+path)
	return err == nil && strings.TrimSpace(string(out)) == "tree", nil
}

// GutterChange is one changed block of a working-tree file compared with
// HEAD, as `git diff -U0` reports it. Line numbers are 1-based; a count of 0
// means the start is the line before the insertion or deletion point.
type GutterChange struct {
	OldStart int    `json:"oldStart"`
	OldLines int    `json:"oldLines"`
	NewStart int    `json:"newStart"`
	NewLines int    `json:"newLines"`
	Kind     string `json:"kind"`    // "added", "modified" or "deleted"
	OldText  string `json:"oldText"` // the lines at HEAD that this block replaced
}

// WorktreeLineChanges returns the changed line ranges of path in the working
// tree versus HEAD, for the change markers in the file viewer. Untracked
// files and repositories without commits have none.
func (r *Repo) WorktreeLineChanges(ctx context.Context, path string) ([]GutterChange, error) {
	if !filepath.IsLocal(filepath.FromSlash(path)) {
		return nil, fmt.Errorf("path outside the repository: %q", path)
	}
	if !r.HasHead(ctx) {
		return []GutterChange{}, nil
	}
	out, err := r.Git(ctx, "diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames",
		"--ignore-submodules=all", "--src-prefix=a/", "--dst-prefix=b/", "HEAD", "--", path)
	if err != nil {
		return nil, err
	}
	return hfParseZeroContextDiff(out), nil
}

// hfParseZeroContextDiff reads the hunks of a one-file `git diff -U0`.
func hfParseZeroContextDiff(out []byte) []GutterChange {
	changes := []GutterChange{}
	var cur *GutterChange
	var old strings.Builder
	flush := func() {
		if cur == nil {
			return
		}
		cur.OldText = old.String()
		switch {
		case cur.OldLines == 0:
			cur.Kind = "added"
		case cur.NewLines == 0:
			cur.Kind = "deleted"
		default:
			cur.Kind = "modified"
		}
		changes = append(changes, *cur)
		cur = nil
		old.Reset()
	}
	inHunks := false
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "@@ ") {
			flush()
			h, ok := hfParseHunkHeader(line)
			if !ok {
				continue
			}
			inHunks = true
			cur = &h
			continue
		}
		if !inHunks || cur == nil {
			continue
		}
		if strings.HasPrefix(line, "diff --git ") {
			break // a second file: not ours
		}
		if rest, ok := strings.CutPrefix(line, "-"); ok {
			old.WriteString(rest)
			old.WriteByte('\n')
		}
	}
	flush()
	return changes
}

// hfParseHunkHeader reads "@@ -a[,b] +c[,d] @@ …".
func hfParseHunkHeader(line string) (GutterChange, bool) {
	f := strings.Fields(line)
	if len(f) < 3 || !strings.HasPrefix(f[1], "-") || !strings.HasPrefix(f[2], "+") {
		return GutterChange{}, false
	}
	parse := func(s string) (int, int, bool) {
		start, count, found := strings.Cut(s, ",")
		a, err := strconv.Atoi(start)
		if err != nil {
			return 0, 0, false
		}
		n := 1
		if found {
			if n, err = strconv.Atoi(count); err != nil {
				return 0, 0, false
			}
		}
		return a, n, true
	}
	oStart, oLines, ok1 := parse(f[1][1:])
	nStart, nLines, ok2 := parse(f[2][1:])
	if !ok1 || !ok2 {
		return GutterChange{}, false
	}
	return GutterChange{OldStart: oStart, OldLines: oLines, NewStart: nStart, NewLines: nLines}, true
}

// MapLineToOld maps a 1-based line of the new side of changes to the
// matching line on the old side: lines after a block shift by its size, a
// line inside a modified block maps into the old block, and an added line
// maps to the old line just before the insertion (at least 1).
func MapLineToOld(changes []GutterChange, line int) int {
	offset := 0
	for _, c := range changes {
		// Normalise zero-length ranges to their insertion point.
		ns, oStart := c.NewStart, c.OldStart
		if c.NewLines == 0 {
			ns++
		}
		if c.OldLines == 0 {
			oStart++
		}
		switch {
		case line >= ns+c.NewLines:
			offset += c.OldLines - c.NewLines
		case line >= ns:
			if c.OldLines == 0 {
				return max(1, oStart-1)
			}
			return oStart + min(line-ns, c.OldLines-1)
		}
	}
	return max(1, line+offset)
}
