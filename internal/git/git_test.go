package git

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

var ctx = context.Background()

// TestMain keeps the user's own git config (signing, hooks path, …) out of the tests.
func TestMain(m *testing.M) {
	os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	os.Exit(m.Run())
}

// newRepo creates an empty repository with a committer identity.
func newRepo(t *testing.T) *Repo {
	t.Helper()
	dir := t.TempDir()
	sh(t, dir, "git", "init", "-q", "-b", "main")
	sh(t, dir, "git", "config", "user.name", "Test")
	sh(t, dir, "git", "config", "user.email", "test@example.com")
	sh(t, dir, "git", "config", "commit.gpgsign", "false")
	r, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func sh(t *testing.T, dir string, name string, args ...string) string {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s %v: %v\n%s", name, args, err, out)
	}
	return string(out)
}

func write(t *testing.T, r *Repo, path, content string) {
	t.Helper()
	full := filepath.Join(r.Root, path)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func headFiles(t *testing.T, r *Repo) map[string]string {
	t.Helper()
	files := map[string]string{}
	for _, name := range strings.Split(strings.TrimSuffix(sh(t, r.Root, "git", "ls-tree", "-r", "-z", "--name-only", "HEAD"), "\x00"), "\x00") {
		files[name] = sh(t, r.Root, "git", "show", "HEAD:"+name)
	}
	return files
}

func statusMap(t *testing.T, r *Repo) map[string]Change {
	t.Helper()
	changes, err := r.Status(ctx)
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]Change{}
	for _, c := range changes {
		m[c.Path] = c
	}
	return m
}

func TestStatusCombinesIndexAndWorktree(t *testing.T) {
	r := newRepo(t)
	write(t, r, "mod.txt", "1\n")
	write(t, r, "del.txt", "1\n")
	write(t, r, "old.txt", "rename me\nwith enough content to detect\n")
	write(t, r, "staged-del.txt", "1\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")

	write(t, r, "mod.txt", "2\n")
	os.Remove(filepath.Join(r.Root, "del.txt"))
	sh(t, r.Root, "git", "rm", "-q", "staged-del.txt")
	sh(t, r.Root, "git", "mv", "old.txt", "new.txt")
	write(t, r, "added.txt", "new\n")
	sh(t, r.Root, "git", "add", "added.txt")
	write(t, r, "added.txt", "new, then edited\n")
	write(t, r, "added-then-gone.txt", "x\n")
	sh(t, r.Root, "git", "add", "added-then-gone.txt")
	os.Remove(filepath.Join(r.Root, "added-then-gone.txt"))
	write(t, r, "dir with space/ünï cödé.txt", "u\n")

	got := statusMap(t, r)
	want := map[string]Change{
		"mod.txt":                     {Path: "mod.txt", Status: StatusModified},
		"del.txt":                     {Path: "del.txt", Status: StatusDeleted},
		"staged-del.txt":              {Path: "staged-del.txt", Status: StatusDeleted},
		"new.txt":                     {Path: "new.txt", OrigPath: "old.txt", Status: StatusRenamed},
		"added.txt":                   {Path: "added.txt", Status: StatusAdded},
		"dir with space/ünï cödé.txt": {Path: "dir with space/ünï cödé.txt", Status: StatusUntracked},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("status\n got: %+v\nwant: %+v", got, want)
	}
}

func TestCommitOnlySelectedAndKeepsUserIndex(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a1\n")
	write(t, r, "b.txt", "b1\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")

	write(t, r, "a.txt", "a2\n")
	write(t, r, "b.txt", "b2\n")
	sh(t, r.Root, "git", "add", "b.txt") // user staged b.txt themselves
	write(t, r, "b.txt", "b3\n")
	write(t, r, "c.txt", "untracked\n")

	res, err := r.Commit(ctx, CommitOptions{Message: "change a\n\nbody", Paths: []string{"a.txt"}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Subject != "change a" || len(res.Hash) != 40 || res.Warning != "" {
		t.Fatalf("unexpected result %+v", res)
	}

	files := headFiles(t, r)
	if files["a.txt"] != "a2\n" || files["b.txt"] != "b1\n" || files["c.txt"] != "" {
		t.Fatalf("HEAD has wrong content: %v", files)
	}
	// a.txt is clean everywhere; b.txt keeps the user's staged "b2".
	if staged := sh(t, r.Root, "git", "diff", "--cached", "--name-only"); strings.TrimSpace(staged) != "b.txt" {
		t.Fatalf("staged files = %q, want b.txt", staged)
	}
	if b := sh(t, r.Root, "git", "show", ":b.txt"); b != "b2\n" {
		t.Fatalf("index b.txt = %q, want b2", b)
	}
	st := statusMap(t, r)
	if _, ok := st["a.txt"]; ok {
		t.Fatalf("a.txt still listed as changed: %+v", st)
	}
}

func TestCommitUntrackedDeletedAndRenamed(t *testing.T) {
	r := newRepo(t)
	write(t, r, "gone.txt", "1\n")
	write(t, r, "old.txt", "rename me\nwith enough content to detect\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")

	os.Remove(filepath.Join(r.Root, "gone.txt"))
	os.Mkdir(filepath.Join(r.Root, "sub"), 0o755)
	sh(t, r.Root, "git", "mv", "old.txt", "sub/new.txt")
	write(t, r, "fresh file.txt", "hello\n")

	if _, err := r.Commit(ctx, CommitOptions{Message: "mixed", Paths: []string{"gone.txt", "sub/new.txt", "fresh file.txt"}}); err != nil {
		t.Fatal(err)
	}
	files := headFiles(t, r)
	if _, ok := files["gone.txt"]; ok {
		t.Error("gone.txt still in HEAD")
	}
	if _, ok := files["old.txt"]; ok {
		t.Error("old.txt still in HEAD")
	}
	if files["sub/new.txt"] == "" || files["fresh file.txt"] != "hello\n" {
		t.Errorf("missing files in HEAD: %v", files)
	}
	if st := statusMap(t, r); len(st) != 0 {
		t.Errorf("working tree not clean after commit: %+v", st)
	}
}

func TestInitialCommit(t *testing.T) {
	r := newRepo(t)
	write(t, r, "one.txt", "1\n")
	write(t, r, "two.txt", "2\n")
	if _, err := r.Commit(ctx, CommitOptions{Message: "first", Paths: []string{"one.txt"}}); err != nil {
		t.Fatal(err)
	}
	files := headFiles(t, r)
	if len(files) != 1 || files["one.txt"] != "1\n" {
		t.Fatalf("HEAD = %v", files)
	}
	if st := statusMap(t, r); st["two.txt"].Status != StatusUntracked {
		t.Fatalf("two.txt should stay untracked: %+v", st)
	}
}

func TestAmend(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "1\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "first")
	write(t, r, "a.txt", "2\n")
	sh(t, r.Root, "git", "commit", "-qam", "second")

	msg, err := r.LastCommitMessage(ctx)
	if err != nil || msg != "second" {
		t.Fatalf("LastCommitMessage = %q, %v", msg, err)
	}

	// Message-only amend.
	if _, err := r.Commit(ctx, CommitOptions{Message: "second, reworded", Amend: true}); err != nil {
		t.Fatal(err)
	}
	// Amend with a new file.
	write(t, r, "b.txt", "b\n")
	if _, err := r.Commit(ctx, CommitOptions{Message: "second, with b", Paths: []string{"b.txt"}, Amend: true}); err != nil {
		t.Fatal(err)
	}
	if n := strings.TrimSpace(sh(t, r.Root, "git", "rev-list", "--count", "HEAD")); n != "2" {
		t.Fatalf("commit count = %s, want 2", n)
	}
	files := headFiles(t, r)
	if files["a.txt"] != "2\n" || files["b.txt"] != "b\n" {
		t.Fatalf("HEAD = %v", files)
	}
}

func TestCommitErrors(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "1\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	write(t, r, "a.txt", "2\n")

	if _, err := r.Commit(ctx, CommitOptions{Message: "  ", Paths: []string{"a.txt"}}); err == nil {
		t.Error("empty message accepted")
	}
	if _, err := r.Commit(ctx, CommitOptions{Message: "x"}); err == nil {
		t.Error("empty selection accepted")
	}
	if _, err := r.Commit(ctx, CommitOptions{Message: "x", Paths: []string{"not-changed.txt"}}); err == nil {
		t.Error("selection with no changes accepted")
	}

	hook := filepath.Join(r.GitDir, "hooks", "pre-commit")
	os.MkdirAll(filepath.Dir(hook), 0o755)
	os.WriteFile(hook, []byte("#!/bin/sh\necho 'lint failed: fix it' >&2\nexit 1\n"), 0o755)
	_, err := r.Commit(ctx, CommitOptions{Message: "x", Paths: []string{"a.txt"}})
	if err == nil || !strings.Contains(err.Error(), "lint failed: fix it") {
		t.Fatalf("hook failure not reported: %v", err)
	}
	if files := headFiles(t, r); files["a.txt"] != "1\n" {
		t.Fatal("rejected commit changed HEAD")
	}
}

func TestFileDiff(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.go", "package a\n")
	write(t, r, "bin.dat", "\x00\x01\x02")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	write(t, r, "a.go", "package a\n\nfunc A() {}\n")
	write(t, r, "bin.dat", "\x00\x01\x03")

	d, err := r.FileDiff(ctx, Change{Path: "a.go", Status: StatusModified})
	if err != nil {
		t.Fatal(err)
	}
	if d.Original != "package a\n" || d.Modified != "package a\n\nfunc A() {}\n" {
		t.Fatalf("diff = %+v", d)
	}
	d, err = r.FileDiff(ctx, Change{Path: "bin.dat", Status: StatusModified})
	if err != nil || !d.Binary {
		t.Fatalf("binary not detected: %+v, %v", d, err)
	}
	if _, err := r.FileDiff(ctx, Change{Path: "../outside", Status: StatusModified}); err == nil {
		t.Fatal("path traversal accepted")
	}
}

func TestSnapshotBranchAndLog(t *testing.T) {
	upstream := newRepo(t)
	write(t, upstream, "a.txt", "1\n")
	sh(t, upstream.Root, "git", "add", ".")
	sh(t, upstream.Root, "git", "commit", "-qm", "first")

	clone := t.TempDir()
	sh(t, clone, "git", "clone", "-q", upstream.Root, ".")
	sh(t, clone, "git", "config", "user.name", "Test")
	sh(t, clone, "git", "config", "user.email", "test@example.com")
	r, err := Open(ctx, clone)
	if err != nil {
		t.Fatal(err)
	}
	write(t, r, "b.txt", "local\n")
	sh(t, clone, "git", "add", ".")
	sh(t, clone, "git", "commit", "-qm", "local work")
	write(t, upstream, "a.txt", "2\n")
	sh(t, upstream.Root, "git", "commit", "-qam", "remote work")
	sh(t, clone, "git", "fetch", "-q")
	write(t, r, "c.txt", "untracked\n")

	snap, err := r.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b := snap.Branch
	if b.Head != "main" || b.Upstream != "origin/main" || b.Ahead != 1 || b.Behind != 1 || b.Detached || len(b.Oid) != 40 {
		t.Fatalf("branch = %+v", b)
	}
	if len(snap.Changes) != 1 || snap.Changes[0].Path != "c.txt" {
		t.Fatalf("changes = %+v", snap.Changes)
	}

	commits, err := r.Log(ctx, 10, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(commits) != 3 {
		t.Fatalf("log has %d commits, want 3: %+v", len(commits), commits)
	}
	last, err := r.LastCommit(ctx)
	if err != nil || last.Subject != "local work" || last.Author != "Test" || !slices.Contains(last.Refs, Ref{Name: "main", Kind: RefBranch, Current: true}) {
		t.Fatalf("last commit = %+v, %v", last, err)
	}

	if !slices.ContainsFunc(commits, func(c CommitInfo) bool { return slices.Contains(c.Refs, Ref{Name: "origin/main", Kind: RefRemote}) }) {
		t.Fatalf("origin/main not found in refs: %+v", commits)
	}
	if r.State() != StateClean {
		t.Fatalf("state = %q", r.State())
	}
	sh(t, clone, "git", "checkout", "-q", "--detach")
	if snap, _ := r.Snapshot(ctx); !snap.Branch.Detached || snap.Branch.Head != "" {
		t.Fatalf("detached branch = %+v", snap.Branch)
	}
}

func TestSnapshotUnbornBranch(t *testing.T) {
	r := newRepo(t)
	snap, err := r.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if snap.Branch.Head != "main" || snap.Branch.Oid != "" {
		t.Fatalf("unborn branch = %+v", snap.Branch)
	}
	if last, err := r.LastCommit(ctx); last != nil || err != nil {
		t.Fatalf("LastCommit on unborn = %+v, %v", last, err)
	}
}

func TestBranches(t *testing.T) {
	upstream := newRepo(t)
	write(t, upstream, "a.txt", "1\n")
	sh(t, upstream.Root, "git", "add", ".")
	sh(t, upstream.Root, "git", "commit", "-qm", "first")
	clone := t.TempDir()
	sh(t, clone, "git", "clone", "-q", upstream.Root, ".")
	sh(t, clone, "git", "branch", "feat/x")
	r, err := Open(ctx, clone)
	if err != nil {
		t.Fatal(err)
	}
	got, err := r.Branches(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, b := range got {
		names = append(names, b.Name)
	}
	if !reflect.DeepEqual(names, []string{"feat/x", "main", "origin/main"}) {
		t.Fatalf("branches = %v", names)
	}
	if !got[1].Current || got[1].Upstream != "origin/main" || got[0].Current || !got[2].Remote || got[2].Time == 0 {
		t.Fatalf("branch details = %+v", got)
	}
}

func TestLineWriterSplitsProgress(t *testing.T) {
	var lines []string
	var buf bytes.Buffer
	w := &lineWriter{buf: &buf, onLine: func(s string) { lines = append(lines, s) }}
	w.Write([]byte("Counting: 10%\rCounting: 5"))
	w.Write([]byte("0%\rCounting: 100%, done.\nremote: ok\n"))
	want := []string{"Counting: 10%", "Counting: 50%", "Counting: 100%, done.", "remote: ok"}
	if !reflect.DeepEqual(lines, want) {
		t.Fatalf("lines = %q, want %q", lines, want)
	}
	if buf.Len() == 0 {
		t.Fatal("output not kept")
	}
}

func TestCommandLog(t *testing.T) {
	r := newRepo(t)
	before := len(RecentCommands())
	r.Git(ctx, "status")
	r.Git(ctx, "no-such-command")
	recs := RecentCommands()
	if len(recs) < before+2 {
		t.Fatalf("got %d records, want at least %d", len(recs), before+2)
	}
	last := recs[len(recs)-1]
	if last.Args[0] != "no-such-command" || last.ExitCode == 0 || last.Stderr == "" {
		t.Fatalf("last record = %+v", last)
	}
}

func TestFileAt(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "one\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "1")
	write(t, r, "a.txt", "two\n")
	sh(t, r.Root, "git", "commit", "-qam", "2")
	write(t, r, "a.txt", "three\n")

	for rev, want := range map[string]string{"HEAD": "two\n", "HEAD~1": "one\n", Worktree: "three\n"} {
		got, err := r.FileAt(ctx, rev, "a.txt")
		if err != nil || got.Content != want {
			t.Errorf("FileAt(%s) = %+v, %v; want %q", rev, got, err, want)
		}
	}
	if got, _ := r.FileAt(ctx, "HEAD", "nope.txt"); !got.Missing {
		t.Error("missing file not reported")
	}
	if _, err := r.FileAt(ctx, "--output=x", "a.txt"); err == nil {
		t.Error("option-like revision accepted")
	}
	if _, err := r.FileAt(ctx, "HEAD", "../x"); err == nil {
		t.Error("path traversal accepted")
	}
}

func TestCommitIdentity(t *testing.T) {
	r := newRepo(t)
	if id := r.CommitIdentity(ctx); *id != (Identity{Name: "Test", Email: "test@example.com"}) {
		t.Fatalf("identity = %+v", id)
	}
	sh(t, r.Root, "git", "config", "--unset", "user.email")
	if id := r.CommitIdentity(ctx); *id != (Identity{Name: "Test"}) {
		t.Fatalf("without user.email = %+v", id)
	}
}

func TestOpenAndInit(t *testing.T) {
	ctx := context.Background()
	t.Setenv("LANG", "zh_CN.UTF-8") // a translated git must be understood too
	t.Setenv("LC_ALL", "zh_CN.UTF-8")
	dir := t.TempDir()
	plain := filepath.Join(dir, "plain")
	os.MkdirAll(filepath.Join(plain, "sub"), 0o755)
	os.WriteFile(filepath.Join(plain, "a.txt"), []byte("1\n"), 0o644)

	if _, err := Open(ctx, plain); !errors.Is(err, ErrNotRepo) {
		t.Fatalf("plain folder: %v, want ErrNotRepo", err)
	}
	// Failures a new repository is no answer to.
	broken := filepath.Join(dir, "broken")
	os.MkdirAll(broken, 0o755)
	os.WriteFile(filepath.Join(broken, ".git"), []byte("gitdir: /nowhere\n"), 0o644)
	for _, p := range []string{filepath.Join(dir, "missing"), filepath.Join(plain, "a.txt"), broken} {
		if _, err := Open(ctx, p); err == nil || errors.Is(err, ErrNotRepo) {
			t.Errorf("open %s: %v, want another error", p, err)
		}
		if _, err := Init(ctx, p); err == nil {
			t.Errorf("init %s succeeded", p)
		}
	}
	SetExecutable(filepath.Join(dir, "no-git"))
	_, err := Open(ctx, plain)
	SetExecutable("")
	if err == nil || errors.Is(err, ErrNotRepo) {
		t.Errorf("without git: %v, want another error", err)
	}

	r, err := Init(ctx, plain)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := r.Snapshot(ctx)
	if err != nil || len(snap.Changes) != 1 || snap.Changes[0].Path != "a.txt" {
		t.Fatalf("after init: %+v %v", snap, err)
	}
	// Inside a repository there is nothing to make: it is that repository.
	if sub, err := Init(ctx, filepath.Join(plain, "sub")); err != nil || sub.Root != r.Root {
		t.Fatalf("init in a subfolder: %+v %v, want %s", sub, err, r.Root)
	}
}
