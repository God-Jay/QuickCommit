package git

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// shMayFail runs a command that is expected to fail (a conflicting merge).
func shMayFail(t *testing.T, dir string, name string, args ...string) {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	_ = cmd.Run()
}

func readFile(t *testing.T, r *Repo, path string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(r.Root, path))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func exists(r *Repo, path string) bool {
	_, err := os.Stat(filepath.Join(r.Root, path))
	return err == nil
}

// conflictRepo makes a merge in progress with every kind of conflict:
// both-modified (mod.txt), deleted by us (del-us.txt), deleted by them
// (del-them.txt) and added by both (add.txt).
func conflictRepo(t *testing.T) *Repo {
	t.Helper()
	r := newRepo(t)
	write(t, r, "mod.txt", "one\ntwo\nthree\n")
	write(t, r, "del-us.txt", "base\n")
	write(t, r, "del-them.txt", "base\n")
	write(t, r, "clean.txt", "a\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "base")

	sh(t, r.Root, "git", "checkout", "-qb", "other")
	write(t, r, "mod.txt", "one\nTHEIRS\nthree\n")
	write(t, r, "del-us.txt", "theirs changed\n")
	sh(t, r.Root, "git", "rm", "-q", "del-them.txt")
	write(t, r, "add.txt", "theirs add\n")
	write(t, r, "clean.txt", "a\nfrom other\n")
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-qm", "other")

	sh(t, r.Root, "git", "checkout", "-q", "main")
	write(t, r, "mod.txt", "one\nOURS\nthree\n")
	sh(t, r.Root, "git", "rm", "-q", "del-us.txt")
	write(t, r, "del-them.txt", "ours changed\n")
	write(t, r, "add.txt", "ours add\n")
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-qm", "main")
	shMayFail(t, r.Root, "git", "merge", "other")
	if r.State() != StateMerging {
		t.Fatal("expected a merge in progress")
	}
	return r
}

func TestConflictsAreClassified(t *testing.T) {
	r := conflictRepo(t)
	list, err := r.Conflicts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]ConflictKind{}
	for _, c := range list {
		got[c.Path] = c.Kind
	}
	want := map[string]ConflictKind{
		"mod.txt":      ConflictBothModified,
		"del-us.txt":   ConflictDeletedByUs,
		"del-them.txt": ConflictDeletedByThem,
		"add.txt":      ConflictBothAdded,
	}
	if len(got) != len(want) {
		t.Fatalf("conflicts = %v, want %v", got, want)
	}
	for p, k := range want {
		if got[p] != k {
			t.Errorf("%s: %s, want %s", p, got[p], k)
		}
	}
	sides := r.Sides(ctx)
	if sides.State != StateMerging || sides.Ours != "main" || !strings.Contains(sides.Theirs, "other") {
		t.Errorf("sides = %+v", sides)
	}
}

func TestAcceptOurs(t *testing.T) {
	r := conflictRepo(t)
	if err := r.AcceptOurs(ctx, []string{"mod.txt", "del-us.txt", "del-them.txt", "add.txt"}); err != nil {
		t.Fatal(err)
	}
	if list, _ := r.Conflicts(ctx); len(list) != 0 {
		t.Fatalf("still conflicted: %v", list)
	}
	if got := readFile(t, r, "mod.txt"); got != "one\nOURS\nthree\n" {
		t.Errorf("mod.txt = %q", got)
	}
	if exists(r, "del-us.txt") {
		t.Error("del-us.txt should stay deleted")
	}
	if got := readFile(t, r, "del-them.txt"); got != "ours changed\n" {
		t.Errorf("del-them.txt = %q", got)
	}
	if got := readFile(t, r, "add.txt"); got != "ours add\n" {
		t.Errorf("add.txt = %q", got)
	}
	// Continue commits the merge with MERGE_MSG.
	if err := r.ContinueOperation(ctx, "", nil); err != nil {
		t.Fatal(err)
	}
	if r.State() != StateClean {
		t.Fatal("merge should be done")
	}
	if subj := strings.TrimSpace(sh(t, r.Root, "git", "log", "-1", "--format=%s")); !strings.Contains(subj, "other") {
		t.Errorf("merge subject = %q", subj)
	}
	if parents := strings.Fields(sh(t, r.Root, "git", "log", "-1", "--format=%P")); len(parents) != 2 {
		t.Errorf("parents = %v", parents)
	}
	if got := headFiles(t, r)["clean.txt"]; got != "a\nfrom other\n" {
		t.Errorf("clean.txt = %q", got)
	}
}

func TestAcceptTheirs(t *testing.T) {
	r := conflictRepo(t)
	if err := r.AcceptTheirs(ctx, []string{"mod.txt", "del-us.txt", "del-them.txt", "add.txt"}); err != nil {
		t.Fatal(err)
	}
	if list, _ := r.Conflicts(ctx); len(list) != 0 {
		t.Fatalf("still conflicted: %v", list)
	}
	if got := readFile(t, r, "mod.txt"); got != "one\nTHEIRS\nthree\n" {
		t.Errorf("mod.txt = %q", got)
	}
	if got := readFile(t, r, "del-us.txt"); got != "theirs changed\n" {
		t.Errorf("del-us.txt = %q", got)
	}
	if exists(r, "del-them.txt") {
		t.Error("del-them.txt should be deleted")
	}
	// It is staged as deleted, not left unmerged or untracked.
	if out := sh(t, r.Root, "git", "status", "--porcelain", "--", "del-them.txt"); !strings.HasPrefix(out, "D ") {
		t.Errorf("del-them.txt status = %q", out)
	}
	// Accepting a path that is no longer conflicted fails.
	if err := r.AcceptTheirs(ctx, []string{"mod.txt"}); err == nil {
		t.Error("expected an error for a resolved path")
	}
}

func TestMergeInputAndResolve(t *testing.T) {
	r := conflictRepo(t)
	in, err := r.MergeInput(ctx, "mod.txt")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(in.BaseLines, "") != "one\ntwo\nthree\n" || strings.Join(in.OursLines, "") != "one\nOURS\nthree\n" || strings.Join(in.TheirsLines, "") != "one\nTHEIRS\nthree\n" {
		t.Fatalf("input = %+v", in)
	}
	if kinds := kinds(in.Chunks); len(kinds) != 3 || kinds[1] != ChunkConflict {
		t.Fatalf("chunks = %+v", in.Chunks)
	}
	if _, err := r.MergeInput(ctx, "del-us.txt"); err == nil {
		t.Error("a delete/modify conflict can't be merged in the tool")
	}
	if in, err := r.MergeInput(ctx, "add.txt"); err != nil || len(in.BaseLines) != 0 {
		t.Errorf("add.txt: %v %+v", err, in)
	}
	if err := r.ResolveConflict(ctx, "mod.txt", "one\nmerged\nthree\n"); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, r, "mod.txt"); got != "one\nmerged\nthree\n" {
		t.Errorf("mod.txt = %q", got)
	}
	if out := sh(t, r.Root, "git", "ls-files", "-u", "--", "mod.txt"); out != "" {
		t.Errorf("mod.txt still unmerged: %q", out)
	}
	// Continue refuses while other files are unresolved.
	if err := r.ContinueOperation(ctx, "msg", nil); !errors.Is(err, ErrUnresolved) {
		t.Errorf("continue = %v, want ErrUnresolved", err)
	}
}

func TestAbortMerge(t *testing.T) {
	r := conflictRepo(t)
	if err := r.SkipOperation(ctx, nil); err == nil {
		t.Error("a merge can't skip")
	}
	if err := r.AbortOperation(ctx, nil); err != nil {
		t.Fatal(err)
	}
	if r.State() != StateClean {
		t.Fatal("merge should be aborted")
	}
	if got := readFile(t, r, "mod.txt"); got != "one\nOURS\nthree\n" {
		t.Errorf("mod.txt = %q", got)
	}
}

// rebaseConflictRepo rebases two commits of "topic" onto main; the first
// one conflicts.
func rebaseConflictRepo(t *testing.T) *Repo {
	t.Helper()
	r := newRepo(t)
	write(t, r, "f.txt", "base\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "base")
	sh(t, r.Root, "git", "checkout", "-qb", "topic")
	write(t, r, "f.txt", "topic\n")
	sh(t, r.Root, "git", "commit", "-qam", "topic change")
	write(t, r, "g.txt", "g\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "topic second")
	sh(t, r.Root, "git", "checkout", "-q", "main")
	write(t, r, "f.txt", "main\n")
	sh(t, r.Root, "git", "commit", "-qam", "main change")
	sh(t, r.Root, "git", "checkout", "-q", "topic")
	shMayFail(t, r.Root, "git", "rebase", "main")
	if r.State() != StateRebasing {
		t.Fatal("expected a rebase in progress")
	}
	return r
}

func TestRebaseContinueAndSkip(t *testing.T) {
	r := rebaseConflictRepo(t)
	sides := r.Sides(ctx)
	if !strings.Contains(sides.Ours, "main change") || !strings.Contains(sides.Theirs, "topic change") {
		t.Errorf("sides = %+v", sides)
	}
	if err := r.ContinueOperation(ctx, "", nil); !errors.Is(err, ErrUnresolved) {
		t.Fatalf("continue = %v", err)
	}
	if err := r.AcceptTheirs(ctx, []string{"f.txt"}); err != nil {
		t.Fatal(err)
	}
	var lines []string
	if err := r.ContinueOperation(ctx, "", func(l string) { lines = append(lines, l) }); err != nil {
		t.Fatal(err)
	}
	if r.State() != StateClean {
		t.Fatal("rebase should be done")
	}
	subjects := sh(t, r.Root, "git", "log", "--format=%s")
	if subjects != "topic second\ntopic change\nmain change\nbase\n" {
		t.Errorf("log = %q", subjects)
	}

	r = rebaseConflictRepo(t)
	if err := r.SkipOperation(ctx, nil); err != nil {
		t.Fatal(err)
	}
	if r.State() != StateClean {
		t.Fatal("rebase should be done after skipping")
	}
	if subjects := sh(t, r.Root, "git", "log", "--format=%s"); subjects != "topic second\nmain change\nbase\n" {
		t.Errorf("log after skip = %q", subjects)
	}
}

func TestCherryPickContinueAndAbort(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", "base\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "base")
	sh(t, r.Root, "git", "checkout", "-qb", "topic")
	write(t, r, "f.txt", "topic\n")
	sh(t, r.Root, "git", "commit", "-qam", "pick me")
	sh(t, r.Root, "git", "checkout", "-q", "main")
	write(t, r, "f.txt", "main\n")
	sh(t, r.Root, "git", "commit", "-qam", "main")

	shMayFail(t, r.Root, "git", "cherry-pick", "topic")
	if r.State() != StateCherryPicking {
		t.Fatal("expected a cherry-pick in progress")
	}
	if err := r.AbortOperation(ctx, nil); err != nil {
		t.Fatal(err)
	}
	if r.State() != StateClean || readFile(t, r, "f.txt") != "main\n" {
		t.Fatal("cherry-pick should be aborted")
	}

	shMayFail(t, r.Root, "git", "cherry-pick", "topic")
	if err := r.ResolveConflict(ctx, "f.txt", "both\n"); err != nil {
		t.Fatal(err)
	}
	if err := r.ContinueOperation(ctx, "", nil); err != nil {
		t.Fatal(err)
	}
	if subj := strings.TrimSpace(sh(t, r.Root, "git", "log", "-1", "--format=%s")); subj != "pick me" || r.State() != StateClean {
		t.Errorf("after continue: %q %q", subj, r.State())
	}
}

func TestMergeMessageStripsComments(t *testing.T) {
	r := conflictRepo(t)
	msg, err := r.MergeMessage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(msg, "other") || strings.Contains(msg, "#") {
		t.Errorf("message = %q", msg)
	}
	if err := r.AcceptOurs(ctx, []string{"mod.txt", "del-us.txt", "del-them.txt", "add.txt"}); err != nil {
		t.Fatal(err)
	}
	if err := r.ContinueOperation(ctx, "Custom merge message", nil); err != nil {
		t.Fatal(err)
	}
	if subj := strings.TrimSpace(sh(t, r.Root, "git", "log", "-1", "--format=%s")); subj != "Custom merge message" {
		t.Errorf("subject = %q", subj)
	}
}
