package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Rebase actions, as in git's todo list.
const (
	RebasePick   = "pick"
	RebaseReword = "reword" // Message is the new message
	RebaseEdit   = "edit"   // stop after applying it
	RebaseSquash = "squash" // meld into the previous commit; Message is the combined message
	RebaseFixup  = "fixup"  // meld into the previous commit, keeping its message
	RebaseDrop   = "drop"
)

// RebaseEntry is one line of an interactive rebase, oldest first.
type RebaseEntry struct {
	Hash    string `json:"hash"`
	Action  string `json:"action"`
	Subject string `json:"subject"`
	Message string `json:"message"` // full message; the new one for reword and squash
	Author  string `json:"author"`
	Time    int64  `json:"time"` // author time, Unix seconds
}

// RebasePlan is what an interactive rebase from a commit would rewrite.
type RebasePlan struct {
	Base    string        `json:"base"`    // the oldest commit rewritten
	Head    string        `json:"head"`    // HEAD when the plan was read
	Branch  string        `json:"branch"`  // the current branch, "" when detached
	Entries []RebaseEntry `json:"entries"` // base … HEAD, oldest first, all "pick"
}

// RebasePlanFrom reads the commits from base (included) up to HEAD.
func (r *Repo) RebasePlanFrom(ctx context.Context, base string) (*RebasePlan, error) {
	if err := r.logRequireClean(); err != nil {
		return nil, err
	}
	baseHash, err := r.resolveLogCommit(ctx, base)
	if err != nil {
		return nil, err
	}
	head, err := r.resolveLogCommit(ctx, "HEAD")
	if err != nil {
		return nil, errors.New("there is no commit to rebase")
	}
	if _, err := r.Git(ctx, "merge-base", "--is-ancestor", baseHash, head); err != nil {
		return nil, fmt.Errorf("%s is not on the current branch", baseHash[:8])
	}
	const format = "--format=%H%x1f%P%x1f%an%x1f%at%x1f%s%x1f%B%x1e"
	baseOut, err := r.Git(ctx, "log", "-1", format, baseHash)
	if err != nil {
		return nil, err
	}
	out, err := r.Git(ctx, "log", "--reverse", "--topo-order", format, baseHash+".."+head)
	if err != nil {
		return nil, err
	}
	out = append(baseOut, out...)
	plan := &RebasePlan{Base: baseHash, Head: head}
	if b, err := r.Git(ctx, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		plan.Branch = strings.TrimSpace(string(b))
	}
	var entries []RebaseEntry
	for _, rec := range strings.Split(string(out), "\x1e") {
		rec = strings.TrimLeft(rec, "\n")
		if rec == "" {
			continue
		}
		f := strings.SplitN(rec, "\x1f", 6)
		if len(f) != 6 {
			continue
		}
		if len(strings.Fields(f[1])) > 1 {
			return nil, fmt.Errorf("commit %s is a merge: rebasing across merge commits isn't supported", f[0][:8])
		}
		t, _ := strconv.ParseInt(f[3], 10, 64)
		entries = append(entries, RebaseEntry{Hash: f[0], Action: RebasePick, Author: f[2], Time: t, Subject: f[4], Message: strings.TrimRight(f[5], "\n")})
	}
	if len(entries) == 0 || entries[0].Hash != baseHash {
		return nil, errors.New("could not list the commits to rebase")
	}
	plan.Entries = entries
	return plan, nil
}

// shellQuote quotes s for the POSIX shell git runs editors and exec lines with.
func logShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// InteractiveRebase rewrites base…HEAD as entries say (their order is the new
// order). head must be the HEAD the entries were planned against: if the
// branch moved since, nothing is done. On conflicts or an "edit" step the
// repository stays in the rebase.
func (r *Repo) InteractiveRebase(ctx context.Context, base, head string, entries []RebaseEntry, onLine func(string)) (*HistoryOutcome, error) {
	plan, err := r.RebasePlanFrom(ctx, base)
	if err != nil {
		return nil, err
	}
	if plan.Head != head {
		return nil, errors.New("the branch has changed since the rebase was planned; open it again")
	}
	want := map[string]bool{}
	for _, e := range plan.Entries {
		want[e.Hash] = true
	}
	if len(entries) != len(plan.Entries) {
		return nil, errors.New("the rebase must list every commit from the selected one to HEAD")
	}
	seen := map[string]bool{}
	first := true
	for _, e := range entries {
		if !want[e.Hash] || seen[e.Hash] {
			return nil, fmt.Errorf("unexpected commit %s in the rebase", e.Hash)
		}
		seen[e.Hash] = true
		switch e.Action {
		case RebasePick, RebaseReword, RebaseEdit, RebaseDrop:
		case RebaseSquash, RebaseFixup:
			if first {
				return nil, fmt.Errorf("%s has no earlier commit to %s into", e.Hash[:8], e.Action)
			}
		default:
			return nil, fmt.Errorf("unknown rebase action %q", e.Action)
		}
		if (e.Action == RebaseReword || e.Action == RebaseSquash) && strings.TrimSpace(e.Message) == "" {
			return nil, fmt.Errorf("the message for %s is empty", e.Hash[:8])
		}
		if e.Action != RebaseDrop {
			first = false
		}
	}

	dir := filepath.Join(r.GitDir, "quickcommit", "rebase")
	_ = os.RemoveAll(dir) // left from an earlier rebase; none is in progress now
	dir = filepath.Join(dir, strconv.FormatInt(time.Now().UnixNano(), 36))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	gitCmd := logShellQuote(gitPath())
	var todo strings.Builder
	for i, e := range entries {
		amend := func() error {
			file := filepath.Join(dir, fmt.Sprintf("msg-%d.txt", i))
			if err := os.WriteFile(file, []byte(e.Message), 0o644); err != nil {
				return err
			}
			// --no-verify: like git's own reword, don't run pre-commit hooks on a rebase step.
			fmt.Fprintf(&todo, "exec %s commit --amend --allow-empty --no-verify --cleanup=whitespace -F %s\n", gitCmd, logShellQuote(filepath.ToSlash(file)))
			return nil
		}
		switch e.Action {
		case RebaseReword:
			fmt.Fprintf(&todo, "pick %s\n", e.Hash)
			if err := amend(); err != nil {
				return nil, err
			}
		case RebaseSquash:
			fmt.Fprintf(&todo, "fixup %s\n", e.Hash)
			if err := amend(); err != nil {
				return nil, err
			}
		default:
			fmt.Fprintf(&todo, "%s %s\n", e.Action, e.Hash)
		}
	}
	todoFile := filepath.Join(dir, "todo")
	if err := os.WriteFile(todoFile, []byte(todo.String()), 0o644); err != nil {
		return nil, err
	}

	args := []string{"-c", "rebase.missingCommitsCheck=ignore", "-c", "rebase.abbreviateCommands=false",
		"rebase", "--interactive", "--autostash", "--no-autosquash"}
	parent, perr := r.resolveLogCommit(ctx, plan.Base+"^")
	if perr != nil {
		args = append(args, "--root")
	} else {
		args = append(args, parent)
	}
	env := []string{
		"GIT_SEQUENCE_EDITOR=cp " + logShellQuote(filepath.ToSlash(todoFile)),
		"GIT_EDITOR=:",
		"LC_ALL=C", "LANGUAGE=C",
	}
	out, err := run(ctx, r.Root, env, nil, onLine, args...)
	if err != nil && r.State() == StateClean {
		return nil, logLocalChangesError("Rebase", err)
	}
	return r.logSequenceOutcome(ctx, out, err)
}

// logPlanFor reads the plan from the oldest of hashes, and the set of hashes.
func (r *Repo) logPlanFor(ctx context.Context, hashes []string) (*RebasePlan, map[string]bool, error) {
	hs, err := r.logResolveAll(ctx, hashes)
	if err != nil {
		return nil, nil, err
	}
	sel := map[string]bool{}
	for _, h := range hs {
		sel[h] = true
	}
	// The oldest selected commit is the one with the most commits above it.
	oldest, most := "", -1
	for _, h := range hs {
		out, err := r.Git(ctx, "rev-list", "--count", h+"..HEAD")
		if err != nil {
			return nil, nil, err
		}
		n, _ := strconv.Atoi(strings.TrimSpace(string(out)))
		if _, err := r.Git(ctx, "merge-base", "--is-ancestor", h, "HEAD"); err != nil {
			return nil, nil, fmt.Errorf("%s is not on the current branch", h[:8])
		}
		if n > most {
			oldest, most = h, n
		}
	}
	plan, err := r.RebasePlanFrom(ctx, oldest)
	if err != nil {
		return nil, nil, err
	}
	return plan, sel, nil
}

// EditCommitMessage rewords a commit: HEAD by amending (staged changes are
// not included), an older commit with a rebase.
func (r *Repo) EditCommitMessage(ctx context.Context, hash, message string, onLine func(string)) (*HistoryOutcome, error) {
	if strings.TrimSpace(message) == "" {
		return nil, errors.New("the commit message is empty")
	}
	full, err := r.resolveLogCommit(ctx, hash)
	if err != nil {
		return nil, err
	}
	head, err := r.resolveLogCommit(ctx, "HEAD")
	if err != nil {
		return nil, err
	}
	if full == head {
		if _, err := r.gitWith(ctx, []string{"GIT_EDITOR=:"}, []byte(message), "commit", "--amend", "--only", "--allow-empty", "--cleanup=whitespace", "-F", "-"); err != nil {
			return nil, err
		}
		return &HistoryOutcome{}, nil
	}
	plan, err := r.RebasePlanFrom(ctx, full)
	if err != nil {
		return nil, err
	}
	plan.Entries[0].Action = RebaseReword
	plan.Entries[0].Message = message
	return r.InteractiveRebase(ctx, plan.Base, plan.Head, plan.Entries, onLine)
}

// SquashCommits melds the selected commits into the oldest of them, moving
// the others up behind it. message is the new message; "" keeps the oldest
// commit's message (fixup).
func (r *Repo) SquashCommits(ctx context.Context, hashes []string, message string, onLine func(string)) (*HistoryOutcome, error) {
	plan, sel, err := r.logPlanFor(ctx, hashes)
	if err != nil {
		return nil, err
	}
	if len(sel) < 2 {
		return nil, errors.New("select at least two commits to squash")
	}
	var moved []RebaseEntry
	for _, e := range plan.Entries[1:] {
		if sel[e.Hash] {
			e.Action = RebaseFixup
			moved = append(moved, e)
		}
	}
	if message != "" {
		moved[len(moved)-1].Action = RebaseSquash
		moved[len(moved)-1].Message = message
	}
	entries := []RebaseEntry{plan.Entries[0]}
	entries = append(entries, moved...)
	for _, e := range plan.Entries[1:] {
		if !sel[e.Hash] {
			entries = append(entries, e)
		}
	}
	return r.InteractiveRebase(ctx, plan.Base, plan.Head, entries, onLine)
}

// DropCommits removes commits from the current branch with a rebase.
func (r *Repo) DropCommits(ctx context.Context, hashes []string, onLine func(string)) (*HistoryOutcome, error) {
	plan, sel, err := r.logPlanFor(ctx, hashes)
	if err != nil {
		return nil, err
	}
	for i := range plan.Entries {
		if sel[plan.Entries[i].Hash] {
			plan.Entries[i].Action = RebaseDrop
		}
	}
	return r.InteractiveRebase(ctx, plan.Base, plan.Head, plan.Entries, onLine)
}
