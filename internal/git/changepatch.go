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

// PartialPatch is the selected lines of one file as a patch against HEAD.
// Selection is the selection it was built from, with Hash set to the diff
// it matched, so a later rollback removes exactly these lines.
type PartialPatch struct {
	ChangePatch
	Selection FileSelection
}

// SelectionPatches turns line selections into one patch per file, against
// HEAD with context: the content a commit of those lines would record. A
// selection that covers every line of its file is returned in whole
// instead, and one that covers nothing is skipped. Only modified files can
// be split; a part of a new or deleted file is refused.
func (r *Repo) SelectionPatches(ctx context.Context, partial []FileSelection) (parts []PartialPatch, whole []string, err error) {
	if len(partial) == 0 {
		return nil, nil, nil
	}
	changes, err := r.Status(ctx)
	if err != nil {
		return nil, nil, err
	}
	byPath := make(map[string]Change, len(changes))
	for _, c := range changes {
		byPath[c.Path] = c
	}
	var zero bytes.Buffer
	for _, fs := range partial {
		c, ok := byPath[fs.Path]
		if !ok {
			return nil, nil, fmt.Errorf("%s %w", fs.Path, ErrDiffChanged)
		}
		if c.Status == StatusConflict {
			return nil, nil, fmt.Errorf("%s has unresolved conflicts", fs.Path)
		}
		fh, err := r.FileHunks(ctx, c)
		if err != nil {
			return nil, nil, err
		}
		if fs.Hash != "" && fs.Hash != fh.Hash {
			return nil, nil, fmt.Errorf("%s %w", fs.Path, ErrDiffChanged)
		}
		patch, full, err := fh.BuildPatch(fs.Hunks, true)
		if err != nil {
			return nil, nil, err
		}
		if full {
			whole = append(whole, fs.Path)
			continue
		}
		if patch == nil {
			continue
		}
		if c.Status != StatusModified {
			return nil, nil, fmt.Errorf("%s: only the lines of a modified file can be taken apart; select the whole file", fs.Path)
		}
		zero.Write(patch)
		sel := fs
		sel.Hash = fh.Hash
		parts = append(parts, PartialPatch{ChangePatch: ChangePatch{Change: c}, Selection: sel})
	}
	if len(parts) == 0 {
		return nil, whole, nil
	}
	// Modified files imply a HEAD. Apply the selected lines to HEAD in a
	// temporary index, then diff that index for patches with context.
	index, cleanup, err := r.tempIndex(ctx, true)
	if err != nil {
		return nil, nil, err
	}
	defer cleanup()
	env := []string{"GIT_INDEX_FILE=" + index}
	if _, err := r.gitWith(ctx, env, zero.Bytes(), "apply", "--cached", "--unidiff-zero", "--whitespace=nowarn", "-"); err != nil {
		return nil, nil, fmt.Errorf("could not apply the selected lines: %w", err)
	}
	for i := range parts {
		args := hunkDiffArgs("--cached", "--binary", "-U3", "--full-index", "HEAD", "--", parts[i].Change.Path)
		patch, err := r.gitWith(ctx, env, nil, args...)
		if err != nil {
			return nil, nil, err
		}
		parts[i].Patch = patch
	}
	return parts, whole, nil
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
