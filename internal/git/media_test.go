package git

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func readMedia(t *testing.T, r *Repo, rev, p string) (string, string, error) {
	t.Helper()
	m, err := r.MediaAt(ctx, rev, p)
	if err != nil {
		return "", "", err
	}
	defer m.Close()
	b, err := io.ReadAll(m)
	return string(b), m.Type, err
}

func TestMediaAt(t *testing.T) {
	r := newRepo(t)
	write(t, r, "img/a.png", "old")
	write(t, r, "notes.txt", "text")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "1")
	write(t, r, "img/a.png", "new")

	for rev, want := range map[string]string{Worktree: "new", "HEAD": "old"} {
		got, typ, err := readMedia(t, r, rev, "img/a.png")
		if err != nil || got != want || typ != "image/png" {
			t.Errorf("MediaAt(%s) = %q %q, %v; want %q", rev, got, typ, err, want)
		}
	}
	if _, _, err := readMedia(t, r, Worktree, "notes.txt"); err == nil {
		t.Error("non-media file opened")
	}
	if _, _, err := readMedia(t, r, Worktree, "../x.png"); err == nil {
		t.Error("path traversal accepted")
	}
	if _, _, err := readMedia(t, r, "--output=x", "img/a.png"); err == nil {
		t.Error("option-like revision accepted")
	}
	if _, _, err := readMedia(t, r, Worktree, "missing.png"); !errors.Is(err, ErrMediaNotFound) {
		t.Errorf("missing file: %v", err)
	}
	if _, _, err := readMedia(t, r, "HEAD", "missing.png"); !errors.Is(err, ErrMediaNotFound) {
		t.Errorf("missing file at HEAD: %v", err)
	}

	// Symlinks: inside the repository is fine, outside is refused.
	if err := os.Symlink("img/a.png", filepath.Join(r.Root, "inside.png")); err != nil {
		t.Fatal(err)
	}
	if got, _, err := readMedia(t, r, Worktree, "inside.png"); err != nil || got != "new" {
		t.Errorf("symlink inside the repository: %q, %v", got, err)
	}
	outside := filepath.Join(t.TempDir(), "secret.png")
	if err := os.WriteFile(outside, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(r.Root, "outside.png")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := readMedia(t, r, Worktree, "outside.png"); err == nil {
		t.Error("symlink out of the repository followed")
	}
}

func TestMediaType(t *testing.T) {
	for p, want := range map[string]string{"a/B.PNG": "image/png", "x.pdf": "application/pdf", "v.mp4": "video/mp4", "a.md": "", "Makefile": ""} {
		if got := MediaType(p); got != want {
			t.Errorf("MediaType(%q) = %q, want %q", p, got, want)
		}
	}
}
