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

// Open finds the repository that contains dir.
func Open(ctx context.Context, dir string) (*Repo, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	out, err := run(ctx, abs, nil, nil, "rev-parse", "--show-toplevel", "--absolute-git-dir")
	if err != nil {
		return nil, fmt.Errorf("%s is not inside a git working tree", abs)
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) != 2 {
		return nil, fmt.Errorf("unexpected rev-parse output: %q", out)
	}
	return &Repo{Root: lines[0], GitDir: lines[1]}, nil
}

// Git runs a git command in the repository root and returns its stdout.
func (r *Repo) Git(ctx context.Context, args ...string) ([]byte, error) {
	return run(ctx, r.Root, nil, nil, args...)
}

// gitWith runs git with extra environment variables and optional stdin.
func (r *Repo) gitWith(ctx context.Context, env []string, stdin []byte, args ...string) ([]byte, error) {
	return run(ctx, r.Root, env, stdin, args...)
}

func run(ctx context.Context, dir string, env []string, stdin []byte, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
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
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		out := stderr.String()
		if strings.TrimSpace(out) == "" {
			out = stdout.String()
		}
		return stdout.Bytes(), &Error{Args: args, Output: out, Err: err}
	}
	return stdout.Bytes(), nil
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
