package watch

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestRelevant(t *testing.T) {
	r := &repo{realRoot: "/w", realGitDir: "/w/.git"}
	cases := map[string]bool{
		"/w/main.go":                  true,
		"/w/sub/dir/file.txt":         true,
		"/w/.git/index":               true,
		"/w/.git/HEAD":                true,
		"/w/.git/refs/heads/main":     true,
		"/w/.git/rebase-merge/done":   true,
		"/w/.git/objects/ab/cdef":     false,
		"/w/.git/logs/HEAD":           false,
		"/w/.git/index.lock":          false,
		"/w/.git/quickcommit-index-1": false,
		"/elsewhere/file":             false,
		"/wx/file":                    false,
	}
	for path, want := range cases {
		if got := r.relevant(path); got != want {
			t.Errorf("relevant(%q) = %v, want %v", path, got, want)
		}
	}
}

func TestWatcherReportsChanges(t *testing.T) {
	root := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", root).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	changes := make(chan string, 10)
	w := New(func(r string) { changes <- r })
	defer w.Close()
	if err := w.Watch(root, filepath.Join(root, ".git")); err != nil {
		t.Fatal(err)
	}
	// Let the stream settle: events from `git init` can still arrive late
	// when the machine is busy, so wait until nothing comes for a while.
	drain := func() {
		for {
			select {
			case <-changes:
			case <-time.After(700 * time.Millisecond):
				return
			}
		}
	}
	drain()

	// Noise inside .git is ignored.
	os.MkdirAll(filepath.Join(root, ".git", "objects", "ab"), 0o755)
	os.WriteFile(filepath.Join(root, ".git", "objects", "ab", "x"), []byte("x"), 0o644)
	select {
	case <-changes:
		t.Fatal("change reported for .git/objects")
	case <-time.After(800 * time.Millisecond):
	}

	drain()
	// A burst of writes is reported once.
	for i := 0; i < 5; i++ {
		os.WriteFile(filepath.Join(root, "f.txt"), []byte{byte(i)}, 0o644)
		time.Sleep(20 * time.Millisecond)
	}
	select {
	case got := <-changes:
		if got != root {
			t.Fatalf("root = %q, want %q", got, root)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no change reported")
	}
	select {
	case <-changes:
		t.Fatal("burst reported more than once")
	case <-time.After(600 * time.Millisecond):
	}
}
