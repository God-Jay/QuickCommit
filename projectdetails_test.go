package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"quickcommit/internal/project"
	"quickcommit/internal/settings"
)

func TestSumNumstat(t *testing.T) {
	out := []byte("3\t1\ta.go\x0010\t0\tdir/b b.go\x00-\t-\timg.png\x005\t5\tother.go\x00")
	ins, del := sumNumstat(out, map[string]bool{"a.go": true, "dir/b b.go": true, "img.png": true})
	if ins != 13 || del != 1 {
		t.Fatalf("got +%d -%d, want +13 -1", ins, del)
	}
}

func TestDetailsSinceLineCounts(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	write := func(name, content string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	run("init", "-q", "-b", "main")
	write("old.txt", "1\n2\n3\n")
	write("new.txt", "a\n")
	run("add", "-A")
	run("commit", "-qm", "init")
	write("old.txt", "x\ny\nz\nw\n") // +4 -3, made "long ago"
	long := time.Now().Add(-48 * time.Hour)
	os.Chtimes(filepath.Join(dir, "old.txt"), long, long)
	write("new.txt", "a\nb\n")    // +1, now
	write("fresh.txt", "1\n2\n3") // a new file: +3, now
	write("blob.bin", "\x00\x01") // binary: no lines

	store, err := project.Open(filepath.Join(t.TempDir(), "projects.json"))
	if err != nil {
		t.Fatal(err)
	}
	prefs, err := settings.Open(filepath.Join(t.TempDir(), "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	s := &ProjectService{core: NewCore(store, prefs)}
	root, err := s.core.AddProject(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	d := s.Details(ctx, root)
	if d.Insertions != 8 || d.Deletions != 3 {
		t.Fatalf("unfiltered: +%d -%d, want +8 -3", d.Insertions, d.Deletions)
	}
	if runtime.GOOS == "linux" {
		t.Skip("Linux uses the status-change time, which Chtimes can't move back")
	}
	// macOS moves the creation time back with the modification time.
	s.SetSince(root, time.Now().Add(-time.Hour).UnixMilli())
	d = s.Details(ctx, root)
	t.Logf("files %+v older %d", d.Files, d.OlderFiles)
	if d.Insertions != 4 || d.Deletions != 0 {
		t.Fatalf("filtered: +%d -%d, want +4 -0", d.Insertions, d.Deletions)
	}
}
