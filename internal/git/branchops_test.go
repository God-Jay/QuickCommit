package git

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func commitFile(t *testing.T, r *Repo, path, content, msg string) {
	t.Helper()
	write(t, r, path, content)
	sh(t, r.Root, "git", "add", "--", path)
	sh(t, r.Root, "git", "commit", "-qm", msg)
}

func currentBranch(t *testing.T, r *Repo) string {
	t.Helper()
	return strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "--abbrev-ref", "HEAD"))
}

func readFile(t *testing.T, r *Repo, path string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(r.Root, path))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func stashCount(t *testing.T, r *Repo) int {
	t.Helper()
	return len(strings.Fields(sh(t, r.Root, "git", "stash", "list", "--format=%H")))
}

func TestValidateBranchName(t *testing.T) {
	r := newRepo(t)
	for _, ok := range []string{"main", "feat/x", "fix-1.2"} {
		if err := r.ValidateBranchName(ctx, ok); err != nil {
			t.Errorf("%q rejected: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "-x", "a..b", "a b", "x.lock", "HEAD", "@{-1}", "a~1", "feat/"} {
		if err := r.ValidateBranchName(ctx, bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if r.ValidateTagName(ctx, "v1.0") != nil || r.ValidateTagName(ctx, "v 1") == nil {
		t.Error("tag name validation")
	}
}

func TestCreateBranch(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "1\n", "one")
	first := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD"))
	commitFile(t, r, "a.txt", "2\n", "two")

	if err := r.CreateBranch(ctx, NewBranchOptions{Name: "feat", StartPoint: first}); err != nil {
		t.Fatal(err)
	}
	if currentBranch(t, r) != "main" || strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "feat")) != first {
		t.Fatal("feat not created at the start point without checkout")
	}
	if err := r.CreateBranch(ctx, NewBranchOptions{Name: "feat"}); err == nil {
		t.Fatal("existing branch overwritten without Overwrite")
	}
	if err := r.CreateBranch(ctx, NewBranchOptions{Name: "feat", Overwrite: true, Checkout: true}); err != nil {
		t.Fatal(err)
	}
	if currentBranch(t, r) != "feat" || sh(t, r.Root, "git", "rev-parse", "feat") != sh(t, r.Root, "git", "rev-parse", "main") {
		t.Fatal("overwrite + checkout")
	}
	if got := r.RecentBranches(ctx); len(got) == 0 || got[0] != "feat" {
		t.Fatalf("recent = %v", got)
	}
	if err := r.CreateBranch(ctx, NewBranchOptions{Name: "bad name"}); err == nil {
		t.Fatal("invalid name accepted")
	}
	if err := r.CreateBranch(ctx, NewBranchOptions{Name: "x", StartPoint: "--orphan"}); err == nil {
		t.Fatal("option-like start point accepted")
	}
}

func TestCheckoutLocalChangesSmartAndForce(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "base\n", "base")
	commitFile(t, r, "b.txt", "b\n", "b")
	sh(t, r.Root, "git", "branch", "other")
	commitFile(t, r, "a.txt", "main\n", "main change")

	// a.txt differs between the branches: a local edit blocks the checkout.
	write(t, r, "a.txt", "main\nlocal\n")
	_, err := r.Checkout(ctx, CheckoutRequest{Ref: "other"}, CheckoutNormal)
	var lc *LocalChangesError
	if !errors.As(err, &lc) || !reflect.DeepEqual(lc.Files, []string{"a.txt"}) {
		t.Fatalf("err = %v (%T)", err, err)
	}
	if currentBranch(t, r) != "main" {
		t.Fatal("branch changed")
	}

	// Smart checkout: the edit conflicts with other's a.txt, so the stash is kept.
	res, err := r.Checkout(ctx, CheckoutRequest{Ref: "other"}, CheckoutSmart)
	if err != nil {
		t.Fatal(err)
	}
	if currentBranch(t, r) != "other" || !res.Conflicts || res.Stash == "" || stashCount(t, r) != 1 || !r.HasConflicts(ctx) {
		t.Fatalf("smart checkout with conflicting changes: %+v", res)
	}
	sh(t, r.Root, "git", "checkout", "-f", "main")
	sh(t, r.Root, "git", "stash", "drop")
}

func TestSmartCheckoutCarriesChanges(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n", "base")
	sh(t, r.Root, "git", "branch", "other")
	commitFile(t, r, "a.txt", "1 main\n2\n3\n4\n5\n6\n7\n8\n", "main edits line 1")
	// A local edit at the other end of a.txt: plain checkout refuses, smart merges it.
	write(t, r, "a.txt", "1 main\n2\n3\n4\n5\n6\n7\n8 local\n")
	write(t, r, "untracked.txt", "u\n")

	if _, err := r.Checkout(ctx, CheckoutRequest{Ref: "other"}, CheckoutNormal); err == nil {
		t.Fatal("checkout over local changes succeeded")
	}
	res, err := r.Checkout(ctx, CheckoutRequest{Ref: "other"}, CheckoutSmart)
	if err != nil {
		t.Fatal(err)
	}
	if res.Conflicts || currentBranch(t, r) != "other" || stashCount(t, r) != 0 {
		t.Fatalf("result %+v, stashes %d", res, stashCount(t, r))
	}
	if got := readFile(t, r, "a.txt"); got != "1\n2\n3\n4\n5\n6\n7\n8 local\n" {
		t.Fatalf("a.txt = %q", got)
	}
	if readFile(t, r, "untracked.txt") != "u\n" {
		t.Fatal("untracked file lost")
	}

	// Force checkout discards local changes.
	res, err = r.Checkout(ctx, CheckoutRequest{Ref: "main"}, CheckoutForce)
	if err != nil || res.Branch != "main" {
		t.Fatal(res, err)
	}
	if got := readFile(t, r, "a.txt"); got != "1 main\n2\n3\n4\n5\n6\n7\n8\n" {
		t.Fatalf("after force a.txt = %q", got)
	}
	if got := r.RecentBranches(ctx); !reflect.DeepEqual(got[:2], []string{"main", "other"}) {
		t.Fatalf("recent = %v", got)
	}
}

func TestCheckoutRemoteTagAndRevision(t *testing.T) {
	up := newRepo(t)
	commitFile(t, up, "a.txt", "1\n", "one")
	sh(t, up.Root, "git", "branch", "feat/x")
	dir := t.TempDir()
	sh(t, dir, "git", "clone", "-q", up.Root, ".")
	r, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	res, err := r.Checkout(ctx, CheckoutRequest{Ref: "origin/feat/x", Remote: true}, CheckoutNormal)
	if err != nil || res.Branch != "feat/x" {
		t.Fatal(res, err)
	}
	if up := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "--abbrev-ref", "feat/x@{upstream}")); up != "origin/feat/x" {
		t.Fatalf("upstream = %q", up)
	}
	// Again: the local branch exists, so it is just checked out.
	sh(t, r.Root, "git", "switch", "-q", "main")
	if res, err := r.Checkout(ctx, CheckoutRequest{Ref: "origin/feat/x", Remote: true}, CheckoutNormal); err != nil || res.Branch != "feat/x" {
		t.Fatal(res, err)
	}

	sh(t, r.Root, "git", "tag", "v1")
	res, err = r.Checkout(ctx, CheckoutRequest{Ref: "v1"}, CheckoutNormal)
	if err != nil || res.Branch != "" || currentBranch(t, r) != "HEAD" {
		t.Fatal("tag checkout should detach", res, err)
	}
	if _, err := r.Checkout(ctx, CheckoutRequest{Ref: "nope"}, CheckoutNormal); err == nil {
		t.Fatal("unknown revision accepted")
	}
}

func TestRenameDeleteAndUpstream(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "1\n", "one")
	sh(t, r.Root, "git", "branch", "merged")
	sh(t, r.Root, "git", "switch", "-q", "-c", "unmerged")
	commitFile(t, r, "b.txt", "b\n", "only on unmerged")
	sh(t, r.Root, "git", "switch", "-q", "main")
	if err := r.SetPopupFavorite("refs/heads/merged", true); err != nil {
		t.Fatal(err)
	}

	if err := r.RenameBranch(ctx, "merged", "renamed"); err != nil {
		t.Fatal(err)
	}
	if !r.RefExists(ctx, "refs/heads/renamed") || r.RefExists(ctx, "refs/heads/merged") {
		t.Fatal("rename")
	}
	if fav := r.PopupFavorites(); !reflect.DeepEqual(fav, []string{"renamed"}) {
		t.Fatalf("favorites after rename = %v", fav)
	}
	if err := r.RenameBranch(ctx, "renamed", "unmerged"); err == nil {
		t.Fatal("rename onto an existing branch")
	}

	if err := r.DeleteBranch(ctx, "main", false); err == nil {
		t.Fatal("deleted the current branch")
	}
	if err := r.DeleteBranch(ctx, "unmerged", false); !errors.Is(err, ErrNotMerged) {
		t.Fatalf("err = %v", err)
	}
	commits, err := r.UnmergedCommits(ctx, "unmerged", 10)
	if err != nil || len(commits) != 1 || commits[0].Subject != "only on unmerged" {
		t.Fatal(commits, err)
	}
	if err := r.DeleteBranch(ctx, "unmerged", true); err != nil {
		t.Fatal(err)
	}
	if err := r.DeleteBranch(ctx, "renamed", false); err != nil {
		t.Fatal(err)
	}
	if len(r.PopupFavorites()) != 0 {
		t.Fatal("deleted branch still a favourite")
	}

	sh(t, r.Root, "git", "branch", "base")
	if err := r.SetUpstream(ctx, "main", "base"); err != nil {
		t.Fatal(err)
	}
	if up := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "--abbrev-ref", "main@{upstream}")); up != "base" {
		t.Fatalf("upstream = %q", up)
	}
	if err := r.UnsetUpstream(ctx, "main"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Git(ctx, "rev-parse", "main@{upstream}"); err == nil {
		t.Fatal("upstream still set")
	}
}

func TestListBranches(t *testing.T) {
	up := newRepo(t)
	commitFile(t, up, "a.txt", "1\n", "one")
	sh(t, up.Root, "git", "branch", "feat/x")
	dir := t.TempDir()
	sh(t, dir, "git", "clone", "-q", up.Root, ".")
	r, _ := Open(ctx, dir)
	sh(t, dir, "git", "config", "user.name", "T")
	sh(t, dir, "git", "config", "user.email", "t@example.com")
	commitFile(t, r, "b.txt", "b\n", "local")
	sh(t, dir, "git", "remote", "add", "my/fork", up.Root)
	sh(t, dir, "git", "fetch", "-q", "my/fork")
	sh(t, dir, "git", "tag", "-a", "-m", "release one", "v1")
	sh(t, dir, "git", "tag", "light")
	sh(t, dir, "git", "switch", "-q", "-c", "topic")
	sh(t, dir, "git", "switch", "-q", "main")

	l, err := r.ListBranches(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if l.Head != "main" || l.HeadHash == "" {
		t.Fatalf("head %q %q", l.Head, l.HeadHash)
	}
	var main *BranchEntry
	for i := range l.Local {
		if l.Local[i].Name == "main" {
			main = &l.Local[i]
		}
	}
	if main == nil || !main.Current || main.Upstream != "origin/main" || main.Ahead != 1 || main.Behind != 0 || main.Subject != "local" {
		t.Fatalf("main = %+v", main)
	}
	var fork *BranchEntry
	for i := range l.Remote {
		if l.Remote[i].Name == "my/fork/feat/x" {
			fork = &l.Remote[i]
		}
	}
	if fork == nil || fork.Remote != "my/fork" || fork.Short != "feat/x" {
		t.Fatalf("remote branches = %+v", l.Remote)
	}
	tags := map[string]TagEntry{}
	for _, tg := range l.Tags {
		tags[tg.Name] = tg
	}
	if !tags["v1"].Annotated || tags["v1"].Subject != "release one" || tags["v1"].Hash != l.HeadHash || tags["light"].Annotated {
		t.Fatalf("tags = %+v", l.Tags)
	}
	if !slices.Contains(l.Recent, "topic") || !slices.Contains(l.Recent, "main") {
		t.Fatalf("recent from reflog = %v", l.Recent)
	}
	if !reflect.DeepEqual(l.Remotes, []string{"my/fork", "origin"}) {
		t.Fatalf("remotes = %v", l.Remotes)
	}
	// Favourites use the file shared with the Log's branch panel (short
	// names, remote branches as remote/name), keep its other keys, and stay
	// out of the working tree.
	favPath := filepath.Join(r.GitDir, "quickcommit", "favorites.json")
	os.MkdirAll(filepath.Dir(favPath), 0o755)
	if err := os.WriteFile(favPath, []byte(`{"branches":["main"],"other":42}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := r.SetPopupFavorite("refs/heads/topic", true); err != nil {
		t.Fatal(err)
	}
	if err := r.SetPopupFavorite("refs/remotes/my/fork/feat/x", true); err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Branches []string `json:"branches"`
		Other    int      `json:"other"`
	}
	b, _ := os.ReadFile(favPath)
	if err := json.Unmarshal(b, &doc); err != nil || !reflect.DeepEqual(doc.Branches, []string{"main", "topic", "my/fork/feat/x"}) || doc.Other != 42 {
		t.Fatalf("favorites.json = %s (%v)", b, err)
	}
	l, err = r.ListBranches(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(l.Favorites, []string{"refs/heads/main", "refs/heads/topic", "refs/remotes/my/fork/feat/x"}) {
		t.Fatalf("favorites as refs = %v", l.Favorites)
	}
	if out := sh(t, dir, "git", "status", "--porcelain"); out != "" {
		t.Fatalf("working tree touched: %q", out)
	}
}

func TestMergeAndRebase(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "base\n", "base")
	sh(t, r.Root, "git", "switch", "-q", "-c", "feat")
	commitFile(t, r, "f.txt", "f\n", "feat work")
	sh(t, r.Root, "git", "switch", "-q", "main")
	commitFile(t, r, "m.txt", "m\n", "main work")

	res, err := r.Merge(ctx, MergeOptions{Branch: "feat", FFOnly: true})
	if err == nil {
		t.Fatalf("ff-only merge of diverged branches: %+v", res)
	}
	res, err = r.Merge(ctx, MergeOptions{Branch: "feat", NoFF: true, Message: "Merge feat"})
	if err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	if subj := strings.TrimSpace(sh(t, r.Root, "git", "log", "-1", "--format=%s")); subj != "Merge feat" {
		t.Fatalf("merge message %q", subj)
	}
	if res, err := r.Merge(ctx, MergeOptions{Branch: "feat"}); err != nil || res.Status != "upToDate" {
		t.Fatal(res, err)
	}

	// Conflicting merge leaves the repository mid-merge.
	sh(t, r.Root, "git", "switch", "-q", "-c", "c1")
	commitFile(t, r, "a.txt", "c1\n", "c1")
	sh(t, r.Root, "git", "switch", "-q", "main")
	commitFile(t, r, "a.txt", "main2\n", "main2")
	res, err = r.Merge(ctx, MergeOptions{Branch: "c1"})
	if err != nil || res.Status != "conflicts" || r.State() != StateMerging {
		t.Fatal(res, err)
	}
	sh(t, r.Root, "git", "merge", "--abort")

	// Rebase feat onto main by name ("Checkout and Rebase onto Current").
	sh(t, r.Root, "git", "switch", "-q", "-c", "feat2", "HEAD~3")
	commitFile(t, r, "g.txt", "g\n", "feat2 work")
	sh(t, r.Root, "git", "switch", "-q", "main")
	res, err = r.Rebase(ctx, RebaseOptions{Onto: "main", Branch: "feat2"})
	if err != nil || res.Status != "ok" || currentBranch(t, r) != "feat2" {
		t.Fatal(res, err)
	}
	if n := strings.TrimSpace(sh(t, r.Root, "git", "rev-list", "--count", "main..feat2")); n != "1" {
		t.Fatalf("feat2 not on top of main: %s", n)
	}
	// Conflicting rebase.
	sh(t, r.Root, "git", "switch", "-q", "c1")
	res, err = r.Rebase(ctx, RebaseOptions{Onto: "main"})
	if err != nil || res.Status != "conflicts" || r.State() != StateRebasing {
		t.Fatal(res, err)
	}
	sh(t, r.Root, "git", "rebase", "--abort")

	// Autostash keeps local changes across the rebase.
	write(t, r, "dirty.txt", "x\n")
	sh(t, r.Root, "git", "add", "dirty.txt")
	sh(t, r.Root, "git", "switch", "-q", "feat")
	if _, err := r.Rebase(ctx, RebaseOptions{Onto: "main"}); err == nil {
		t.Fatal("rebase with local changes and no autostash")
	}
	if res, err := r.Rebase(ctx, RebaseOptions{Onto: "main", Autostash: true}); err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	if readFile(t, r, "dirty.txt") != "x\n" {
		t.Fatal("autostash lost the change")
	}
}

func TestCompareBranchesAndRangeChanges(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "base\n", "base")
	commitFile(t, r, "old name.txt", "some content that\nis long enough\nto detect a rename\n", "add old")
	sh(t, r.Root, "git", "switch", "-q", "-c", "feat")
	sh(t, r.Root, "git", "mv", "old name.txt", "new name.txt")
	sh(t, r.Root, "git", "commit", "-qm", "rename")
	commitFile(t, r, "f.txt", "f\n", "feat file")
	sh(t, r.Root, "git", "switch", "-q", "main")
	commitFile(t, r, "a.txt", "main\n", "main edit")

	c, err := r.CompareBranches(ctx, "main", "feat")
	if err != nil {
		t.Fatal(err)
	}
	if len(c.OnlyInOther) != 2 || len(c.OnlyInBase) != 1 || c.OnlyInBase[0].Subject != "main edit" {
		t.Fatalf("commits: %+v / %+v", c.OnlyInOther, c.OnlyInBase)
	}
	want := []Change{
		{Path: "a.txt", Status: StatusModified},
		{Path: "f.txt", Status: StatusAdded},
		{Path: "new name.txt", OrigPath: "old name.txt", Status: StatusRenamed},
	}
	if !reflect.DeepEqual(c.Files, want) {
		t.Fatalf("files = %+v", c.Files)
	}

	write(t, r, "a.txt", "local\n")
	os.Remove(filepath.Join(r.Root, "old name.txt"))
	got, err := r.RangeChanges(ctx, "feat", Worktree)
	if err != nil {
		t.Fatal(err)
	}
	// Against feat: a.txt differs, f.txt and new name.txt are missing here.
	if len(got) != 3 || got[0].Path != "a.txt" {
		t.Fatalf("worktree changes = %+v", got)
	}
	root := strings.TrimSpace(sh(t, r.Root, "git", "rev-list", "--max-parents=0", "HEAD"))
	if got, err := r.RangeChanges(ctx, "", root); err != nil || len(got) != 1 || got[0].Status != StatusAdded {
		t.Fatal(got, err)
	}
}

func TestTags(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "1\n", "one")
	first := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD"))
	commitFile(t, r, "a.txt", "2\n", "two")
	if err := r.CreateTag(ctx, TagOptions{Name: "v1", Commit: first, Message: "Release 1\n\nNotes"}); err != nil {
		t.Fatal(err)
	}
	if err := r.CreateTag(ctx, TagOptions{Name: "light"}); err != nil {
		t.Fatal(err)
	}
	if err := r.CreateTag(ctx, TagOptions{Name: "v1"}); err == nil {
		t.Fatal("duplicate tag")
	}
	tags, err := r.Tags(ctx)
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]TagEntry{}
	for _, tg := range tags {
		m[tg.Name] = tg
	}
	if !m["v1"].Annotated || m["v1"].Hash != first || m["v1"].Subject != "Release 1" || m["light"].Annotated {
		t.Fatalf("tags = %+v", tags)
	}
	if err := r.DeleteTag(ctx, "v1"); err != nil || r.RefExists(ctx, "refs/tags/v1") {
		t.Fatal("delete tag", err)
	}
	if err := r.DeleteTag(ctx, "v1"); err == nil {
		t.Fatal("deleting a missing tag")
	}
}

func TestOverwrittenFiles(t *testing.T) {
	out := "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\n\tdir/b.txt\nPlease commit your changes or stash them before you switch branches.\nerror: The following untracked working tree files would be overwritten by checkout:\n\tc.txt\nPlease move or remove them before you switch branches.\nAborting\n"
	if got := overwrittenFiles(out); !reflect.DeepEqual(got, []string{"a.txt", "dir/b.txt", "c.txt"}) {
		t.Fatalf("files = %v", got)
	}
	if a, b, g := parseTrack("[ahead 2, behind 3]"); a != 2 || b != 3 || g {
		t.Fatal("track")
	}
	if _, _, g := parseTrack("[gone]"); !g {
		t.Fatal("gone")
	}
	if rm, br := SplitRemoteBranch([]string{"origin", "my", "my/fork"}, "my/fork/a/b"); rm != "my/fork" || br != "a/b" {
		t.Fatal(rm, br)
	}
}
