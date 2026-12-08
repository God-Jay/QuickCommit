package git

import (
	"bytes"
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
	// Author overrides the commit author ("Name <email>"); empty keeps git's.
	Author string `json:"author"`
	// SignOff adds a Signed-off-by trailer (git commit -s).
	SignOff bool `json:"signOff"`
	// Partial commits only the selected hunks and lines of these files. A
	// path listed here and in Paths is committed partially.
	Partial []FileSelection `json:"partial"`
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
// nor gets lost. Whole files are added with `git add -A`; partially selected
// files get a patch of the chosen lines applied with `git apply --cached`.
// After the commit, the real index is reset to the new HEAD for the
// committed paths only; the working tree keeps whatever was not committed.
func (r *Repo) Commit(ctx context.Context, opts CommitOptions) (*CommitResult, error) {
	if strings.TrimSpace(opts.Message) == "" {
		return nil, errors.New("commit message is empty")
	}
	hasHead := r.HasHead(ctx)
	if opts.Amend && !hasHead {
		return nil, errors.New("there is no commit to amend yet")
	}

	sel, err := r.commitSelection(ctx, opts.Paths, opts.Partial)
	if err != nil {
		return nil, err
	}
	if sel.empty() && !opts.Amend {
		return nil, errors.New("no changes selected")
	}

	index, cleanup, err := r.tempIndex(ctx, hasHead)
	if err != nil {
		return nil, err
	}
	defer cleanup()
	env := []string{"GIT_INDEX_FILE=" + index}
	if err := sel.stage(ctx, r, env); err != nil {
		return nil, err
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
	if opts.SignOff {
		args = append(args, "--signoff")
	}
	if a := strings.TrimSpace(opts.Author); a != "" {
		args = append(args, "--author="+a)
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
	// A partially committed file's index entry becomes the committed part;
	// the rest of its changes stay in the working tree.
	if touched := sel.touched(); len(touched) > 0 {
		if _, err := r.gitWith(ctx, nil, nulJoin(touched), "reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			res.Warning = "committed, but updating the index failed: " + err.Error()
		}
	}
	return res, nil
}

// SelectionPatch returns a patch (with context, binary-safe) of the selected
// files and lines against HEAD, the same content a commit would get.
func (r *Repo) SelectionPatch(ctx context.Context, paths []string, partial []FileSelection) ([]byte, error) {
	sel, err := r.commitSelection(ctx, paths, partial)
	if err != nil {
		return nil, err
	}
	if sel.empty() {
		return nil, errors.New("no changes selected")
	}
	hasHead := r.HasHead(ctx)
	index, cleanup, err := r.tempIndex(ctx, hasHead)
	if err != nil {
		return nil, err
	}
	defer cleanup()
	env := []string{"GIT_INDEX_FILE=" + index}
	if err := sel.stage(ctx, r, env); err != nil {
		return nil, err
	}
	base, err := r.changesBase(ctx)
	if err != nil {
		return nil, err
	}
	return r.gitWith(ctx, env, nil, hunkDiffArgs("--cached", "--binary", "-M", "-U3", base)...)
}

// selection is what to put into a temporary index: whole files and patches
// of partially selected ones, checked against a fresh status.
type commitSelection struct {
	pathspecs    []string // whole files, both sides of renames
	patches      []byte   // zero-context patches for partial files
	partialPaths []string
}

func (s *commitSelection) empty() bool { return len(s.pathspecs) == 0 && len(s.patches) == 0 }

func (s *commitSelection) touched() []string {
	return append(append([]string{}, s.pathspecs...), s.partialPaths...)
}

// stage writes the selection into the index named by env.
func (s *commitSelection) stage(ctx context.Context, r *Repo, env []string) error {
	if len(s.pathspecs) > 0 {
		if _, err := r.gitWith(ctx, env, nulJoin(s.pathspecs), "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
			return err
		}
	}
	if len(s.patches) > 0 {
		if _, err := r.gitWith(ctx, env, s.patches, "apply", "--cached", "--unidiff-zero", "--whitespace=nowarn", "-"); err != nil {
			return fmt.Errorf("could not apply the selected lines: %w", err)
		}
	}
	return nil
}

// selection maps the checked paths and partial selections to what to stage,
// using a fresh status and diff so a stale UI cannot commit something that
// no longer matches what the user saw.
func (r *Repo) commitSelection(ctx context.Context, paths []string, partial []FileSelection) (*commitSelection, error) {
	sel := &commitSelection{}
	if len(paths) == 0 && len(partial) == 0 {
		return sel, nil
	}
	changes, err := r.Status(ctx)
	if err != nil {
		return nil, err
	}
	byPath := make(map[string]Change, len(changes))
	for _, c := range changes {
		byPath[c.Path] = c
	}

	isPartial := map[string]bool{}
	for _, fs := range partial {
		isPartial[fs.Path] = true
	}
	var whole []string
	for _, p := range paths {
		if !isPartial[p] {
			whole = append(whole, p)
		}
	}
	var patches bytes.Buffer
	for _, fs := range partial {
		c, ok := byPath[fs.Path]
		if !ok {
			return nil, fmt.Errorf("%s %w", fs.Path, ErrDiffChanged)
		}
		if c.Status == StatusConflict {
			return nil, fmt.Errorf("%s has unresolved conflicts", fs.Path)
		}
		fh, err := r.FileHunks(ctx, c)
		if err != nil {
			return nil, err
		}
		if fs.Hash != "" && fs.Hash != fh.Hash {
			return nil, fmt.Errorf("%s %w", fs.Path, ErrDiffChanged)
		}
		patch, full, err := fh.BuildPatch(fs.Hunks, true)
		if err != nil {
			return nil, err
		}
		switch {
		case full:
			whole = append(whole, fs.Path)
		case patch != nil:
			patches.Write(patch)
			sel.partialPaths = append(sel.partialPaths, fs.Path)
		}
	}
	sel.patches = patches.Bytes()

	seen := map[string]bool{}
	for _, p := range whole {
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
				sel.pathspecs = append(sel.pathspecs, s)
			}
		}
	}
	return sel, nil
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
