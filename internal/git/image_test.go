package git

import (
	"os"
	"path/filepath"
	"testing"
)

func TestImageAt(t *testing.T) {
	r := newRepo(t)
	write(t, r, "img/a.png", "old")
	write(t, r, "notes.txt", "text")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "1")
	write(t, r, "img/a.png", "new")

	for rev, want := range map[string]string{Worktree: "data:image/png;base64,bmV3", "HEAD": "data:image/png;base64,b2xk"} {
		got, err := r.ImageAt(ctx, rev, "img/a.png")
		if err != nil || got != want {
			t.Errorf("ImageAt(%s) = %q, %v; want %q", rev, got, err, want)
		}
	}
	if _, err := r.ImageAt(ctx, Worktree, "notes.txt"); err == nil {
		t.Error("non-image read")
	}
	if _, err := r.ImageAt(ctx, Worktree, "../x.png"); err == nil {
		t.Error("path traversal accepted")
	}
	if _, err := r.ImageAt(ctx, "--output=x", "img/a.png"); err == nil {
		t.Error("option-like revision accepted")
	}
	if _, err := r.ImageAt(ctx, Worktree, "missing.png"); err == nil {
		t.Error("missing image not reported")
	}
	outside := filepath.Join(t.TempDir(), "secret.png")
	if err := os.WriteFile(outside, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(r.Root, "link.png")); err != nil {
		t.Fatal(err)
	}
	if _, err := r.ImageAt(ctx, Worktree, "link.png"); err == nil {
		t.Error("symlink followed")
	}
}
