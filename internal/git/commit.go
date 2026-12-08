package git

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

// CommitOptions is what the user chose in the dialog.
type CommitOptions struct {
	Message string   `json:"message"`
	Paths   []string `json:"paths"` // Change.Path of every checked file
	Amend   bool     `json:"amend"`
}

// CommitResult describes the commit that was made.
type CommitResult struct {
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
	Output  string `json:"output"`            // what `git commit` printed, hooks included
	Warning string `json:"warning,omitempty"` // the commit succeeded but something after it did not
}

// Commit commits the working-tree content of the chosen files, and nothing else.
//
// The commit is built in a temporary index that starts as a copy of HEAD, so
// whatever the user has staged with `git add` neither leaks into the commit
// nor gets lost. After the commit, the real index is updated for the committed
// paths only. This is also the base the per-hunk partial commit will build on:
// it only needs to `git apply --cached` selected hunks into the same temporary
// index instead of adding whole files.
func (r *Repo) Commit(ctx context.Context, opts CommitOptions) (*CommitResult, error) {
	if strings.TrimSpace(opts.Message) == "" {
		return nil, errors.New("commit message is empty")
	}
	hasHead := r.HasHead(ctx)
	if opts.Amend && !hasHead {
		return nil, errors.New("there is no commit to amend yet")
	}

	pathspecs, err := r.selectedPathspecs(ctx, opts.Paths)
	if err != nil {
		return nil, err
	}
	if len(pathspecs) == 0 && !opts.Amend {
		return nil, errors.New("no changes selected")
	}

	index, cleanup, err := r.tempIndex(ctx, hasHead)
	if err != nil {
		return nil, err
	}
	defer cleanup()
	env := []string{"GIT_INDEX_FILE=" + index}

	if len(pathspecs) > 0 {
		if _, err := r.gitWith(ctx, env, nulJoin(pathspecs), "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			return nil, err
		}
	}
	if hasHead && !opts.Amend {
		// `git diff --cached --quiet` exits 1 when there is a difference.
		if _, err := r.gitWith(ctx, env, nil, "diff", "--cached", "--quiet", "HEAD"); err == nil {
			return nil, errors.New("the selected files have no changes compared with HEAD")
		}
	}

	args := []string{"commit", "-F", "-"}
	if opts.Amend {
		args = append(args, "--amend")
	}
	out, err := r.gitWith(ctx, env, []byte(opts.Message), args...)
	if err != nil {
		return nil, err
	}

	res := &CommitResult{Output: strings.TrimSpace(string(out))}
	if b, err := r.Git(ctx, "log", "-1", "--format=%H%n%s", "HEAD"); err == nil {
		hash, subject, _ := strings.Cut(strings.TrimSpace(string(b)), "\n")
		res.Hash, res.Subject = hash, subject
	}

	// Bring the real index in line with the new HEAD for the committed paths,
	// so they don't show up as staged reverts. Other paths keep their state.
	if len(pathspecs) > 0 {
		if _, err := r.gitWith(ctx, nil, nulJoin(pathspecs), "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			res.Warning = "committed, but updating the index failed: " + err.Error()
		}
	}
	return res, nil
}

// selectedPathspecs maps the checked paths to the pathspecs to stage, using a
// fresh status so a stale UI cannot commit something that no longer differs.
func (r *Repo) selectedPathspecs(ctx context.Context, paths []string) ([]string, error) {
	if len(paths) == 0 {
		return nil, nil
	}
	changes, err := r.Status(ctx)
	if err != nil {
		return nil, err
	}
	byPath := make(map[string]Change, len(changes))
	for _, c := range changes {
		byPath[c.Path] = c
	}
	var specs []string
	seen := map[string]bool{}
	for _, p := range paths {
		c, ok := byPath[p]
		if !ok {
			continue // changed back since the dialog loaded
		}
		if c.Status == StatusConflict {
			return nil, fmt.Errorf("%s has unresolved conflicts", p)
		}
		for _, s := range c.pathspecs() {
			if !seen[s] {
				seen[s] = true
				specs = append(specs, s)
			}
		}
	}
	return specs, nil
}

// tempIndex creates an index file holding HEAD's tree. It starts from a copy
// of the real index so file stat data survives and git does not have to
// re-hash the whole working tree.
func (r *Repo) tempIndex(ctx context.Context, hasHead bool) (string, func(), error) {
	f, err := os.CreateTemp(r.GitDir, "quickcommit-index-*")
	if err != nil {
		return "", nil, err
	}
	name := f.Name()
	f.Close()
	cleanup := func() {
		os.Remove(name)
		os.Remove(name + ".lock")
	}
	env := []string{"GIT_INDEX_FILE=" + name}

	if !hasHead {
		os.Remove(name) // git wants no file rather than an empty one
		if _, err := r.gitWith(ctx, env, nil, "read-tree", "--empty"); err != nil {
			cleanup()
			return "", nil, err
		}
		return name, cleanup, nil
	}

	// A one-tree `read-tree -m` keeps stat data for entries that match HEAD.
	if err := copyFile(indexPath(r.GitDir), name); err == nil {
		if _, err := r.gitWith(ctx, env, nil, "read-tree", "-m", "HEAD"); err == nil {
			return name, cleanup, nil
		}
	}
	// No real index yet, or it has unmerged entries: start from HEAD alone.
	os.Remove(name)
	if _, err := r.gitWith(ctx, env, nil, "read-tree", "HEAD"); err != nil {
		cleanup()
		return "", nil, err
	}
	return name, cleanup, nil
}

func indexPath(gitDir string) string {
	if p := os.Getenv("GIT_INDEX_FILE"); p != "" {
		return p
	}
	return gitDir + string(os.PathSeparator) + "index"
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func nulJoin(paths []string) []byte {
	return []byte(strings.Join(paths, "\x00") + "\x00")
}
