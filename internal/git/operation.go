package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// noEditor makes continue commands take the prepared message instead of
// opening an editor we don't have.
var noEditor = []string{"GIT_EDITOR=true", "GIT_SEQUENCE_EDITOR=true"}

// ErrUnresolved is returned when an operation can't continue because files
// still have conflicts.
var ErrUnresolved = errors.New("resolve all conflicts before continuing")

// MergeMessage returns the prepared message of a merge in progress
// (MERGE_MSG), with git's comment lines removed.
func (r *Repo) MergeMessage(ctx context.Context) (string, error) {
	b, err := os.ReadFile(filepath.Join(r.GitDir, "MERGE_MSG"))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	out, err := r.GitWith(ctx, nil, b, "stripspace", "--strip-comments")
	if err != nil {
		return "", err
	}
	return strings.TrimRight(string(out), "\n"), nil
}

// ContinueOperation continues the merge, rebase, cherry-pick or revert in
// progress, read from disk now. A merge is committed with message, or with
// MERGE_MSG when message is empty.
func (r *Repo) ContinueOperation(ctx context.Context, message string, onLine func(string)) error {
	state := r.State()
	if state == StateClean || state == StateBisecting {
		return fmt.Errorf("no merge, rebase, cherry-pick or revert is in progress")
	}
	if c, err := r.Conflicts(ctx); err != nil {
		return err
	} else if len(c) > 0 {
		return ErrUnresolved
	}
	switch state {
	case StateMerging:
		if strings.TrimSpace(message) == "" {
			m, err := r.MergeMessage(ctx)
			if err != nil {
				return err
			}
			message = m
		}
		if strings.TrimSpace(message) == "" {
			return fmt.Errorf("the merge commit needs a message")
		}
		_, err := run(ctx, r.Root, noEditor, []byte(message+"\n"), onLine, "commit", "--cleanup=whitespace", "-F", "-")
		return err
	case StateRebasing:
		_, err := r.GitProgress(ctx, noEditor, onLine, "rebase", "--continue")
		return err
	case StateCherryPicking:
		_, err := r.GitProgress(ctx, noEditor, onLine, "cherry-pick", "--continue")
		return err
	case StateReverting:
		_, err := r.GitProgress(ctx, noEditor, onLine, "revert", "--continue")
		return err
	}
	return nil
}

// AbortOperation abandons the operation in progress and restores the state
// from before it started.
func (r *Repo) AbortOperation(ctx context.Context, onLine func(string)) error {
	var cmd string
	switch r.State() {
	case StateMerging:
		cmd = "merge"
	case StateRebasing:
		cmd = "rebase"
	case StateCherryPicking:
		cmd = "cherry-pick"
	case StateReverting:
		cmd = "revert"
	default:
		return fmt.Errorf("no merge, rebase, cherry-pick or revert is in progress")
	}
	_, err := r.GitProgress(ctx, noEditor, onLine, cmd, "--abort")
	return err
}

// SkipOperation skips the commit a rebase or cherry-pick stopped at.
func (r *Repo) SkipOperation(ctx context.Context, onLine func(string)) error {
	var cmd string
	switch r.State() {
	case StateRebasing:
		cmd = "rebase"
	case StateCherryPicking:
		cmd = "cherry-pick"
	default:
		return fmt.Errorf("only a rebase or cherry-pick can skip a commit")
	}
	_, err := r.GitProgress(ctx, noEditor, onLine, cmd, "--skip")
	return err
}
