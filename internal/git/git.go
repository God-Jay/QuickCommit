// Package git wraps the git command line for QuickCommit.
//
// Everything goes through the real `git` binary rather than a Go library, so
// hooks, signing, credential helpers and the user's own config behave exactly
// as they do in a terminal.
package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

// Repo is a git working tree.
type Repo struct {
	Root   string // absolute path of the working tree root
	GitDir string // absolute path of the .git directory
}

// Error is a failed git invocation, carrying git's own output.
type Error struct {
	Args   []string
	Output string
	Err    error
}

func (e *Error) Error() string {
	out := strings.TrimSpace(e.Output)
	if out == "" {
		out = e.Err.Error()
	}
	// Name only the subcommand: the flags are ours, not something the user typed.
	sub := "command"
	for _, a := range e.Args {
		if !strings.HasPrefix(a, "-") {
			sub = a
			break
		}
	}
	return fmt.Sprintf("git %s failed:\n%s", sub, out)
}

func (e *Error) Unwrap() error { return e.Err }

// ErrNotRepo is returned by Open for a folder that no repository contains.
var ErrNotRepo = errors.New("not inside a git working tree")

// Open finds the repository that contains dir. A folder without one is
// ErrNotRepo; any other error means git could not tell (it isn't installed,
// or refuses a folder owned by someone else, say).
func Open(ctx context.Context, dir string) (*Repo, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if fi, err := os.Stat(abs); errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("%s does not exist", abs)
	} else if err == nil && !fi.IsDir() {
		return nil, fmt.Errorf("%s is not a folder", abs)
	}
	// LC_ALL=C: the message is matched below, so it must not be translated.
	out, err := run(ctx, abs, []string{"LC_ALL=C"}, nil, nil, "rev-parse", "--show-toplevel", "--absolute-git-dir")
	if err != nil {
		// With the "(or any of the parent directories)": without it, it is about
		// a .git file pointing nowhere, which a new repository wouldn't mend.
		if strings.Contains(err.Error(), "not a git repository (or any") {
			return nil, fmt.Errorf("%s is %w", abs, ErrNotRepo)
		}
		return nil, err
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) != 2 {
		return nil, fmt.Errorf("unexpected rev-parse output: %q", out)
	}
	return &Repo{Root: lines[0], GitDir: lines[1]}, nil
}

// Init makes dir a repository, unless one contains it already, and opens it.
func Init(ctx context.Context, dir string) (*Repo, error) {
	r, err := Open(ctx, dir)
	if !errors.Is(err, ErrNotRepo) {
		return r, err
	}
	if _, err := RunIn(ctx, dir, nil, nil, "init"); err != nil {
		return nil, err
	}
	return Open(ctx, dir)
}

// Git runs a git command in the repository root and returns its stdout.
func (r *Repo) Git(ctx context.Context, args ...string) ([]byte, error) {
	return run(ctx, r.Root, nil, nil, nil, args...)
}

// GitWith runs git with extra environment variables (e.g. GIT_INDEX_FILE,
// GIT_ASKPASS) and optional stdin.
func (r *Repo) GitWith(ctx context.Context, env []string, stdin []byte, args ...string) ([]byte, error) {
	return run(ctx, r.Root, env, stdin, nil, args...)
}

// gitWith is the unexported name used inside this package.
func (r *Repo) gitWith(ctx context.Context, env []string, stdin []byte, args ...string) ([]byte, error) {
	return run(ctx, r.Root, env, stdin, nil, args...)
}

// GitProgress runs a long command (fetch, push, pull, clone, rebase) and
// calls onLine with each line git writes to stderr as it arrives, so the UI
// can show progress. Git redraws progress with \r; each redraw is a line.
// Pass --progress yourself where the command needs it to report progress
// without a terminal.
func (r *Repo) GitProgress(ctx context.Context, env []string, onLine func(string), args ...string) ([]byte, error) {
	return run(ctx, r.Root, env, nil, onLine, args...)
}

// RunIn runs git in any directory, for commands that have no repository yet
// (clone, init).
func RunIn(ctx context.Context, dir string, env []string, onLine func(string), args ...string) ([]byte, error) {
	return run(ctx, dir, env, nil, onLine, args...)
}

// executable is the git binary to run; see SetExecutable.
var executable atomic.Value // string

// SetExecutable picks the git binary ("" means "git" from PATH).
func SetExecutable(path string) {
	executable.Store(path)
}

func gitPath() string {
	if p, _ := executable.Load().(string); p != "" {
		return p
	}
	return "git"
}

func run(ctx context.Context, dir string, env []string, stdin []byte, onLine func(string), args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, gitPath(), args...)
	cmd.Dir = dir
	// GIT_LITERAL_PATHSPECS: paths we pass are file names, never glob patterns.
	// GIT_TERMINAL_PROMPT=0: never hang waiting for a password on a TTY we don't have.
	cmd.Env = append(os.Environ(), "GIT_LITERAL_PATHSPECS=1", "GIT_TERMINAL_PROMPT=0")
	cmd.Env = append(cmd.Env, env...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	if onLine != nil {
		cmd.Stderr = &lineWriter{buf: &stderr, onLine: onLine}
	} else {
		cmd.Stderr = &stderr
	}
	start := time.Now()
	err := cmd.Run()
	record(dir, args, start, cmd, err, stderr.String())
	if err != nil {
		out := stderr.String()
		if strings.TrimSpace(out) == "" {
			out = stdout.String()
		}
		return stdout.Bytes(), &Error{Args: args, Output: out, Err: err}
	}
	return stdout.Bytes(), nil
}

// lineWriter keeps everything written and reports each \r- or \n-terminated line.
type lineWriter struct {
	buf     *bytes.Buffer
	onLine  func(string)
	pending []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.buf.Write(p)
	for _, b := range p {
		if b == '\n' || b == '\r' {
			if len(w.pending) > 0 {
				w.onLine(string(w.pending))
				w.pending = w.pending[:0]
			}
			continue
		}
		w.pending = append(w.pending, b)
	}
	return len(p), nil
}

// HasHead reports whether HEAD points at a commit (false on an unborn branch).
func (r *Repo) HasHead(ctx context.Context) bool {
	_, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	return err == nil
}

// Branch returns the current branch name, or a short hash when HEAD is detached.
func (r *Repo) Branch(ctx context.Context) string {
	if out, err := r.Git(ctx, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		return strings.TrimSpace(string(out))
	}
	if out, err := r.Git(ctx, "rev-parse", "--short", "HEAD"); err == nil {
		return "(detached " + strings.TrimSpace(string(out)) + ")"
	}
	return ""
}

// LastCommitMessage returns the full message of HEAD, used to prefill an amend.
func (r *Repo) LastCommitMessage(ctx context.Context) (string, error) {
	if !r.HasHead(ctx) {
		return "", nil
	}
	out, err := r.Git(ctx, "log", "-1", "--format=%B", "HEAD")
	if err != nil {
		return "", err
	}
	return strings.TrimRight(string(out), "\n"), nil
}

// Identity is who commits are made as: git config user.name and user.email
// of the repository (local, then global and system config). Either is ""
// when it isn't set.
type Identity struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// CommitIdentity reads the configured commit author.
func (r *Repo) CommitIdentity(ctx context.Context) *Identity {
	get := func(key string) string {
		out, _ := r.Git(ctx, "config", "--get", key) // exit 1: not set
		return strings.TrimSpace(string(out))
	}
	return &Identity{Name: get("user.name"), Email: get("user.email")}
}

// ErrNotFound is returned when a file does not exist at the requested revision.
var ErrNotFound = errors.New("not found")

// ShowHead returns the content of path at HEAD.
func (r *Repo) ShowHead(ctx context.Context, path string) ([]byte, error) {
	if !r.HasHead(ctx) {
		return nil, ErrNotFound
	}
	// "HEAD:path" is always resolved from the repository root.
	out, err := r.Git(ctx, "cat-file", "blob", "HEAD:"+path)
	if err != nil {
		return nil, ErrNotFound
	}
	return out, nil
}
