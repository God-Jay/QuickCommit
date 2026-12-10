package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"unicode/utf8"
)

// MaxDiffBytes is the largest file the diff preview will load.
const MaxDiffBytes = 4 << 20

// DiffContent is both sides of one file, for the diff viewer.
type DiffContent struct {
	Path      string `json:"path"`
	Original  string `json:"original"`  // content at HEAD ("" if the file is new)
	Modified  string `json:"modified"`  // content in the working tree ("" if deleted)
	Binary    bool   `json:"binary"`    // either side looks binary
	TooLarge  bool   `json:"tooLarge"`  // either side is over MaxDiffBytes
	Submodule bool   `json:"submodule"` // path is a submodule; no text to compare
}

// FileDiff loads the HEAD and working-tree versions of a changed file.
func (r *Repo) FileDiff(ctx context.Context, c Change) (*DiffContent, error) {
	if !filepath.IsLocal(filepath.FromSlash(c.Path)) || (c.OrigPath != "" && !filepath.IsLocal(filepath.FromSlash(c.OrigPath))) {
		return nil, fmt.Errorf("path outside the repository: %q", c.Path)
	}
	d := &DiffContent{Path: c.Path, Submodule: c.Submodule}
	if c.Submodule {
		return d, nil
	}

	var original, modified []byte
	if c.Status != StatusAdded && c.Status != StatusUntracked {
		from := c.Path
		if c.OrigPath != "" {
			from = c.OrigPath
		}
		b, err := r.ShowHead(ctx, from)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return nil, err
		}
		original = b
	}
	if c.Status != StatusDeleted {
		b, err := r.readWorktree(c.Path)
		if err != nil {
			return nil, err
		}
		modified = b
	}

	if len(original) > MaxDiffBytes || len(modified) > MaxDiffBytes {
		d.TooLarge = true
		return d, nil
	}
	if looksBinary(original) || looksBinary(modified) {
		d.Binary = true
		return d, nil
	}
	d.Original = string(original)
	d.Modified = string(modified)
	return d, nil
}

// readWorktree reads a file the way git sees it: a symlink is its target text.
func (r *Repo) readWorktree(rel string) ([]byte, error) {
	full := filepath.Join(r.Root, filepath.FromSlash(rel))
	info, err := os.Lstat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		target, err := os.Readlink(full)
		return []byte(target), err
	}
	if info.Size() > MaxDiffBytes {
		return make([]byte, info.Size()), nil // only the size matters past the limit
	}
	return os.ReadFile(full)
}

// looksBinary uses git's own rule of thumb: a NUL byte in the first 8000
// bytes. Text that is not valid UTF-8 is also treated as binary for now,
// because the preview would mangle it.
func looksBinary(b []byte) bool {
	head := b
	if len(head) > 8000 {
		head = head[:8000]
	}
	return bytes.IndexByte(head, 0) >= 0 || !utf8.Valid(b)
}

// NewFileLines counts the lines of untracked files, as `git diff` would
// count them added: binary files and ones over MaxDiffBytes count none.
// At most limit files are read.
func (r *Repo) NewFileLines(paths []string, limit int) int {
	n := 0
	for i, p := range paths {
		if i >= limit {
			break
		}
		if !filepath.IsLocal(filepath.FromSlash(p)) {
			continue
		}
		b, err := r.readWorktree(p)
		if err != nil || len(b) == 0 || len(b) > MaxDiffBytes || looksBinary(b) {
			continue
		}
		n += bytes.Count(b, []byte{'\n'})
		if b[len(b)-1] != '\n' {
			n++
		}
	}
	return n
}
