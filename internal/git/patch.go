package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
)

// PatchOptions selects what Create Patch exports: committed changes when
// Commits is set, otherwise the local changes of Paths (all when empty).
type PatchOptions struct {
	Paths   []string `json:"paths"`
	Commits []string `json:"commits"`
}

// CreatePatch returns a patch that `git apply` (and `git am`, for commits)
// can read. Local changes are compared with HEAD, untracked files included;
// the user's index is not touched.
func (r *Repo) CreatePatch(ctx context.Context, opts PatchOptions) (string, error) {
	if len(opts.Commits) > 0 {
		return r.commitsPatch(ctx, opts.Commits)
	}
	return r.localPatch(ctx, opts.Paths)
}

func (r *Repo) commitsPatch(ctx context.Context, commits []string) (string, error) {
	for _, c := range commits {
		if c == "" || c[0] == '-' {
			return "", fmt.Errorf("bad revision %q", c)
		}
	}
	// Oldest first, so the patches apply in order.
	out, err := r.Git(ctx, append([]string{"rev-list", "--no-walk", "--topo-order"}, commits...)...)
	if err != nil {
		return "", err
	}
	hashes := strings.Fields(string(out))
	slices.Reverse(hashes)
	var b strings.Builder
	for _, h := range hashes {
		p, err := r.Git(ctx, "format-patch", "--stdout", "--binary", "-1", h)
		if err != nil {
			return "", err
		}
		b.Write(p)
	}
	if b.Len() == 0 {
		return "", errors.New("the selected commits have no changes to export (merge commits are skipped)")
	}
	return b.String(), nil
}

func (r *Repo) localPatch(ctx context.Context, paths []string) (string, error) {
	hasHead := r.HasHead(ctx)
	var specs []string
	if len(paths) > 0 {
		// Fresh status: renames need both paths, and stale paths are dropped.
		changes, err := r.Status(ctx)
		if err != nil {
			return "", err
		}
		want := map[string]bool{}
		for _, p := range paths {
			want[p] = true
		}
		for _, c := range changes {
			if !want[c.Path] {
				continue
			}
			specs = append(specs, c.Path)
			if c.OrigPath != "" {
				specs = append(specs, c.OrigPath)
			}
		}
		if len(specs) == 0 {
			return "", errors.New("the selected files have no changes")
		}
	}

	f, err := os.CreateTemp(r.GitDir, "quickcommit-patch-index-*")
	if err != nil {
		return "", err
	}
	index := f.Name()
	f.Close()
	os.Remove(index) // git wants no file rather than an empty one
	defer func() {
		os.Remove(index)
		os.Remove(index + ".lock")
	}()
	env := []string{"GIT_INDEX_FILE=" + index}
	tree := []string{"read-tree", "HEAD"}
	if !hasHead {
		tree = []string{"read-tree", "--empty"}
	}
	if _, err := r.GitWith(ctx, env, nil, tree...); err != nil {
		return "", err
	}
	if len(specs) > 0 {
		_, err = r.GitWith(ctx, env, nulJoin(specs), "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul")
	} else {
		_, err = r.GitWith(ctx, env, nil, "add", "-A")
	}
	if err != nil {
		return "", err
	}
	args := []string{"diff", "--cached", "--binary", "-M"}
	if hasHead {
		args = append(args, "HEAD")
	}
	out, err := r.GitWith(ctx, env, nil, args...)
	if err != nil {
		return "", err
	}
	if len(out) == 0 {
		return "", errors.New("there are no changes to export")
	}
	return string(out), nil
}

// ApplyResult is the outcome of `git apply` (or its --check).
type ApplyResult struct {
	OK        bool   `json:"ok"`
	Conflicts bool   `json:"conflicts"` // applied with --3way, leaving conflicts
	Output    string `json:"output"`
}

// ApplyPatch applies a patch to the working tree. With check it only
// reports whether it would apply. threeWay falls back to a three-way merge
// (which also updates the index) when the context doesn't match.
func (r *Repo) ApplyPatch(ctx context.Context, patch []byte, threeWay, check bool) (*ApplyResult, error) {
	if len(patch) == 0 {
		return nil, errors.New("the patch is empty")
	}
	args := []string{"apply", "--verbose"}
	if check {
		args = append(args, "--check")
	}
	if threeWay {
		args = append(args, "--3way")
	}
	args = append(args, "-")
	// --verbose reports on stderr even on success: collect it.
	var lines []string
	out, err := run(ctx, r.Root, nil, patch, func(l string) { lines = append(lines, l) }, args...)
	if err != nil && !errors.As(err, new(*Error)) {
		return nil, err
	}
	res := &ApplyResult{OK: err == nil, Output: strings.TrimSpace(strings.TrimSpace(string(out)) + "\n" + strings.Join(lines, "\n"))}
	if !check && threeWay && err != nil {
		if c, cerr := r.Conflicts(ctx); cerr == nil && len(c) > 0 {
			res.Conflicts = true
		}
	}
	return res, nil
}
