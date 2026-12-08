package git

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func committedRepo(t *testing.T) *Repo {
	t.Helper()
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	write(t, r, "b.txt", "b\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	return r
}

func TestStashPushListFilesApplyDrop(t *testing.T) {
	r := committedRepo(t)
	if ok, err := r.StashPush(ctx, StashOptions{Message: "nothing"}); err != nil || ok {
		t.Fatalf("clean stash = %v %v, want false", ok, err)
	}

	write(t, r, "a.txt", "a changed\n")
	write(t, r, "new.txt", "untracked\n")
	ok, err := r.StashPush(ctx, StashOptions{Message: "my work", IncludeUntracked: true})
	if err != nil || !ok {
		t.Fatalf("stash = %v %v", ok, err)
	}
	if exists(r, "new.txt") || readFile(t, r, "a.txt") != "a\n" {
		t.Fatal("the working tree should be clean after stashing")
	}
	list, err := r.Stashes(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("stashes = %v %v", list, err)
	}
	s := list[0]
	if s.Ref != "stash@{0}" || s.Index != 0 || !strings.Contains(s.Message, "my work") || !s.HasUntracked || s.Base == "" {
		t.Errorf("stash = %+v", s)
	}
	files, err := r.StashFiles(ctx, s.Hash)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]StashFile{}
	for _, f := range files {
		got[f.Path] = f
	}
	if got["a.txt"].Status != StatusModified || !got["new.txt"].Untracked || len(got) != 2 {
		t.Errorf("files = %+v", files)
	}

	// A second stash moves the first to stash@{1}; actions still find it by hash.
	write(t, r, "b.txt", "b changed\n")
	if ok, err := r.StashPush(ctx, StashOptions{}); err != nil || !ok {
		t.Fatal(ok, err)
	}
	res, err := r.StashApply(ctx, s.Hash, true, false)
	if err != nil || res.Conflicts {
		t.Fatalf("pop = %+v %v", res, err)
	}
	if readFile(t, r, "a.txt") != "a changed\n" || readFile(t, r, "new.txt") != "untracked\n" {
		t.Error("pop did not restore the files")
	}
	list, _ = r.Stashes(ctx)
	if len(list) != 1 || strings.Contains(list[0].Message, "my work") {
		t.Errorf("after pop: %+v", list)
	}
	if err := r.StashDrop(ctx, list[0].Hash); err != nil {
		t.Fatal(err)
	}
	if list, _ = r.Stashes(ctx); len(list) != 0 {
		t.Errorf("after drop: %+v", list)
	}
	if err := r.StashDrop(ctx, s.Hash); err == nil {
		t.Error("dropping a stash that is gone should fail")
	}
}

func TestStashKeepIndexAndClear(t *testing.T) {
	r := committedRepo(t)
	write(t, r, "a.txt", "staged\n")
	sh(t, r.Root, "git", "add", "a.txt")
	write(t, r, "b.txt", "unstaged\n")
	if ok, err := r.StashPush(ctx, StashOptions{KeepIndex: true}); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if readFile(t, r, "a.txt") != "staged\n" || readFile(t, r, "b.txt") != "b\n" {
		t.Error("keep-index should leave the staged change")
	}
	write(t, r, "b.txt", "again\n")
	if _, err := r.StashPush(ctx, StashOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := r.StashClear(ctx); err != nil {
		t.Fatal(err)
	}
	if list, _ := r.Stashes(ctx); len(list) != 0 {
		t.Errorf("after clear: %+v", list)
	}
}

func TestStashApplyConflictAndBranch(t *testing.T) {
	r := committedRepo(t)
	write(t, r, "a.txt", "stashed\n")
	if _, err := r.StashPush(ctx, StashOptions{}); err != nil {
		t.Fatal(err)
	}
	list, _ := r.Stashes(ctx)
	hash := list[0].Hash

	// Applying on a branch that changed the same line conflicts; pop keeps the stash.
	write(t, r, "a.txt", "committed\n")
	sh(t, r.Root, "git", "commit", "-qam", "conflicting")
	res, err := r.StashApply(ctx, hash, true, false)
	if err != nil || !res.Conflicts {
		t.Fatalf("pop = %+v %v, want conflicts", res, err)
	}
	if list, _ := r.Stashes(ctx); len(list) != 1 {
		t.Error("a conflicting pop must keep the stash")
	}
	sh(t, r.Root, "git", "reset", "-q", "--hard")

	// Apply as a new branch: from the stash's base, then dropped.
	if err := r.StashBranch(ctx, hash, "from-stash"); err != nil {
		t.Fatal(err)
	}
	if b := r.Branch(ctx); b != "from-stash" {
		t.Errorf("branch = %q", b)
	}
	if readFile(t, r, "a.txt") != "stashed\n" {
		t.Error("stash branch should apply the stash")
	}
	if list, _ := r.Stashes(ctx); len(list) != 0 {
		t.Error("stash branch should drop the stash")
	}
}

func TestCreateAndApplyPatch(t *testing.T) {
	r := committedRepo(t)
	write(t, r, "a.txt", "a changed\n")
	write(t, r, "b.txt", "b changed\n")
	write(t, r, "new.txt", "new file\n")
	sh(t, r.Root, "git", "add", "b.txt") // the real index must not matter, nor change
	indexBefore := sh(t, r.Root, "git", "diff", "--cached", "--name-only")

	patch, err := r.CreatePatch(ctx, PatchOptions{Paths: []string{"a.txt", "new.txt"}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(patch, "+a changed") || !strings.Contains(patch, "+new file") || strings.Contains(patch, "b changed") {
		t.Fatalf("patch = %s", patch)
	}
	if got := sh(t, r.Root, "git", "diff", "--cached", "--name-only"); got != indexBefore {
		t.Errorf("index changed: %q -> %q", indexBefore, got)
	}
	all, err := r.CreatePatch(ctx, PatchOptions{})
	if err != nil || !strings.Contains(all, "b changed") {
		t.Fatalf("all = %v %s", err, all)
	}

	// Apply to a clean checkout.
	sh(t, r.Root, "git", "reset", "-q", "--hard")
	os.Remove(filepath.Join(r.Root, "new.txt"))
	res, err := r.ApplyPatch(ctx, []byte(patch), false, true)
	if err != nil || !res.OK {
		t.Fatalf("check = %+v %v", res, err)
	}
	if readFile(t, r, "a.txt") != "a\n" {
		t.Fatal("--check must not change files")
	}
	if res, err := r.ApplyPatch(ctx, []byte(patch), false, false); err != nil || !res.OK {
		t.Fatalf("apply = %+v %v", res, err)
	}
	if readFile(t, r, "a.txt") != "a changed\n" || readFile(t, r, "new.txt") != "new file\n" {
		t.Error("patch not applied")
	}

	// Once applied, it no longer applies.
	if res, err := r.ApplyPatch(ctx, []byte(patch), false, true); err != nil || res.OK || res.Output == "" {
		t.Errorf("second check = %+v %v", res, err)
	}
	if _, err := r.ApplyPatch(ctx, nil, false, true); err == nil {
		t.Error("an empty patch should fail")
	}
}

func TestApplyPatchThreeWayConflict(t *testing.T) {
	r := committedRepo(t)
	write(t, r, "a.txt", "theirs\n")
	patch, err := r.CreatePatch(ctx, PatchOptions{Paths: []string{"a.txt"}})
	if err != nil {
		t.Fatal(err)
	}
	sh(t, r.Root, "git", "checkout", "--", "a.txt")
	write(t, r, "a.txt", "ours\n")
	sh(t, r.Root, "git", "commit", "-qam", "ours")

	if res, _ := r.ApplyPatch(ctx, []byte(patch), false, true); res.OK {
		t.Fatal("plain check should fail")
	}
	res, err := r.ApplyPatch(ctx, []byte(patch), true, false)
	if err != nil || !res.Conflicts || res.OK {
		t.Fatalf("3-way = %+v %v", res, err)
	}
	if c, _ := r.Conflicts(ctx); len(c) != 1 || c[0].Path != "a.txt" {
		t.Errorf("conflicts = %+v", c)
	}
}

func TestCommitsPatch(t *testing.T) {
	r := committedRepo(t)
	write(t, r, "a.txt", "one\n")
	sh(t, r.Root, "git", "commit", "-qam", "first")
	first := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD"))
	write(t, r, "a.txt", "two\n")
	sh(t, r.Root, "git", "commit", "-qam", "second")
	second := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD"))

	patch, err := r.CreatePatch(ctx, PatchOptions{Commits: []string{second, first}})
	if err != nil {
		t.Fatal(err)
	}
	i1, i2 := strings.Index(patch, "Subject: [PATCH] first"), strings.Index(patch, "Subject: [PATCH] second")
	if i1 < 0 || i2 < 0 || i1 > i2 {
		t.Fatalf("patches out of order:\n%s", patch)
	}

	sh(t, r.Root, "git", "reset", "-q", "--hard", "HEAD~2")
	if res, err := r.ApplyPatch(ctx, []byte(patch), false, false); err != nil || !res.OK {
		t.Fatalf("apply = %+v %v", res, err)
	}
	if readFile(t, r, "a.txt") != "two\n" {
		t.Errorf("a.txt = %q", readFile(t, r, "a.txt"))
	}
}

func TestWorktrees(t *testing.T) {
	r := committedRepo(t)
	dir := filepath.Join(t.TempDir(), "wt")
	if err := r.AddWorktree(ctx, AddWorktreeOptions{Path: dir, Branch: "feature", NewBranch: true}); err != nil {
		t.Fatal(err)
	}
	sh(t, r.Root, "git", "branch", "other")
	dir2 := filepath.Join(t.TempDir(), "wt2")
	if err := r.AddWorktree(ctx, AddWorktreeOptions{Path: dir2, Branch: "other"}); err != nil {
		t.Fatal(err)
	}
	list, err := r.Worktrees(ctx)
	if err != nil || len(list) != 3 {
		t.Fatalf("worktrees = %+v %v", list, err)
	}
	if !list[0].Main || !list[0].Current || list[0].Branch != "main" {
		t.Errorf("main = %+v", list[0])
	}
	if list[1].Branch != "feature" || list[1].Main || list[1].Head == "" || !samePath(list[1].Path, dir) {
		t.Errorf("feature = %+v", list[1])
	}
	if list[2].Branch != "other" {
		t.Errorf("other = %+v", list[2])
	}

	// A dirty worktree is only removed with force.
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := r.RemoveWorktree(ctx, dir, false); err == nil {
		t.Fatal("removing a dirty worktree should need force")
	}
	if err := r.RemoveWorktree(ctx, dir, true); err != nil {
		t.Fatal(err)
	}
	if err := r.RemoveWorktree(ctx, r.Root, true); err == nil {
		t.Error("the main worktree must not be removable")
	}
	if list, _ := r.Worktrees(ctx); len(list) != 2 {
		t.Errorf("after remove: %+v", list)
	}
}
