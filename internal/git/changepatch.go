package git

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"strings"
)

// ChangePatch is one changed file as a binary-safe patch against HEAD.
type ChangePatch struct {
	Change Change
	Patch  []byte
}

// ChangePatches returns a `git diff --binary` patch per changed path, against
// HEAD, untracked files included. Paths without changes are skipped;
// conflicted files and submodules are refused.
func (r *Repo) ChangePatches(ctx context.Context, paths []string) ([]ChangePatch, error) {
	changes, err := r.Status(ctx)
	if err != nil {
		return nil, err
	}
	byPath := make(map[string]Change, len(changes))
	for _, c := range changes {
		byPath[c.Path] = c
	}
	var picked []Change
	var untracked []string
	seen := map[string]bool{}
	for _, p := range paths {
		c, ok := byPath[p]
		if !ok || seen[p] {
			continue
		}
		seen[p] = true
		switch {
		case c.Status == StatusConflict:
			return nil, fmt.Errorf("%s has unresolved conflicts", p)
		case c.Submodule:
			return nil, fmt.Errorf("%s is a submodule; its changes cannot be saved as a patch", p)
		}
		if c.Status == StatusUntracked {
			untracked = append(untracked, p)
		}
		picked = append(picked, c)
	}
	base, err := r.changesBase(ctx)
	if err != nil {
		return nil, err
	}
	var out []ChangePatch
	err = r.withIntentToAdd(ctx, untracked, func(env []string) error {
		for _, c := range picked {
			args := hunkDiffArgs("--binary", "-M", "-U3", "--full-index", base, "--")
			args = append(args, c.pathspecs()...)
			patch, err := r.gitWith(ctx, env, nil, args...)
			if err != nil {
				return err
			}
			if len(bytes.TrimSpace(patch)) == 0 {
				continue
			}
			out = append(out, ChangePatch{Change: c, Patch: patch})
		}
		return nil
	})
	return out, err
}

// WorktreeApplyOptions picks how ApplyWorktreePatch applies a patch.
type WorktreeApplyOptions struct {
	Reverse bool // undo the patch
	Check   bool // only test whether it applies
}

// ApplyWorktreePatch applies a patch to the working tree (not the index). It is all
// or nothing: when any file fails, nothing is changed.
func (r *Repo) ApplyWorktreePatch(ctx context.Context, patch []byte, o WorktreeApplyOptions) error {
	args := []string{"apply", "--whitespace=nowarn"}
	if o.Reverse {
		args = append(args, "-R")
	}
	if o.Check {
		args = append(args, "--check")
	}
	args = append(args, "-")
	_, err := r.gitWith(ctx, nil, patch, args...)
	return err
}

// PatchedContent shows what a patch made from base does to one file: the
// file at base, and the file after applying the patch to base. base may be
// "" or a commit that no longer exists, then the left side is empty and new
// files still show. The working tree and the index are not touched.
func (r *Repo) PatchedContent(ctx context.Context, base string, patch []byte, c Change) (*DiffContent, error) {
	d := &DiffContent{Path: c.Path}
	if bytes.Contains(patch, []byte("\nGIT binary patch\n")) || bytes.Contains(patch, []byte("\nBinary files ")) {
		d.Binary = true
		return d, nil
	}
	f, err := os.CreateTemp(r.GitDir, "quickcommit-index-*")
	if err != nil {
		return nil, err
	}
	name := f.Name()
	f.Close()
	os.Remove(name)
	defer os.Remove(name)
	defer os.Remove(name + ".lock")
	env := []string{"GIT_INDEX_FILE=" + name}

	haveBase := base != "" && !strings.HasPrefix(base, "-")
	if haveBase {
		if _, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", base+"^{commit}"); err != nil {
			haveBase = false
		}
	}
	if haveBase {
		_, err = r.gitWith(ctx, env, nil, "read-tree", base)
	} else {
		_, err = r.gitWith(ctx, env, nil, "read-tree", "--empty")
	}
	if err != nil {
		return nil, err
	}

	var original, modified []byte
	from := c.Path
	if c.OrigPath != "" {
		from = c.OrigPath
	}
	if haveBase && c.Status != StatusAdded && c.Status != StatusUntracked {
		if b, err := r.Git(ctx, "cat-file", "blob", base+":"+from); err == nil {
			original = b
		}
	}
	if _, err := r.gitWith(ctx, env, patch, "apply", "--cached", "--whitespace=nowarn", "-"); err != nil {
		return nil, fmt.Errorf("the shelved patch does not apply to its base commit: %w", err)
	}
	if c.Status != StatusDeleted {
		b, err := r.gitWith(ctx, env, nil, "cat-file", "blob", ":"+c.Path)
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
	d.Original, d.Modified = string(original), string(modified)
	return d, nil
}

// HeadOidOrEmpty returns the commit HEAD points at, or "" on an unborn branch.
func (r *Repo) HeadOidOrEmpty(ctx context.Context) string {
	out, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
