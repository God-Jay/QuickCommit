package git

import (
	"context"
	"fmt"
	"path/filepath"
)

// Worktree as a revision means "the file on disk now".
const Worktree = "WORKTREE"

// FileContent is one version of a file, for viewers and diffs.
type FileContent struct {
	Content  string `json:"content"`
	Missing  bool   `json:"missing"`  // the file does not exist at that revision
	Binary   bool   `json:"binary"`   //
	TooLarge bool   `json:"tooLarge"` // over MaxDiffBytes
}

// FileAt reads path as it is at rev (a hash, branch, tag, "HEAD~2", or
// Worktree). Content is empty when Missing, Binary or TooLarge.
func (r *Repo) FileAt(ctx context.Context, rev, path string) (*FileContent, error) {
	if !filepath.IsLocal(filepath.FromSlash(path)) {
		return nil, fmt.Errorf("path outside the repository: %q", path)
	}
	var b []byte
	if rev == Worktree {
		data, err := r.readWorktree(path)
		if err != nil {
			return nil, err
		}
		if data == nil {
			return &FileContent{Missing: true}, nil
		}
		b = data
	} else {
		if rev == "" || rev[0] == '-' {
			return nil, fmt.Errorf("bad revision %q", rev)
		}
		out, err := r.Git(ctx, "cat-file", "blob", rev+":"+path)
		if err != nil {
			return &FileContent{Missing: true}, nil
		}
		b = out
	}
	switch {
	case len(b) > MaxDiffBytes:
		return &FileContent{TooLarge: true}, nil
	case looksBinary(b):
		return &FileContent{Binary: true}, nil
	}
	return &FileContent{Content: string(b)}, nil
}
