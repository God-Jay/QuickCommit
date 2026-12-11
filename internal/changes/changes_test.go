package changes

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"quickcommit/internal/git"
)

var ctx = context.Background()

func TestMain(m *testing.M) {
	os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	os.Exit(m.Run())
}

func newRepo(t *testing.T) *git.Repo {
	t.Helper()
	dir := t.TempDir()
	sh(t, dir, "git", "init", "-q", "-b", "main")
	sh(t, dir, "git", "config", "user.name", "Test")
	sh(t, dir, "git", "config", "user.email", "test@example.com")
	sh(t, dir, "git", "config", "commit.gpgsign", "false")
	r, err := git.Open(ctx, dir)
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

func write(t *testing.T, r *git.Repo, path, content string) {
	t.Helper()
	full := filepath.Join(r.Root, path)
	os.MkdirAll(filepath.Dir(full), 0o755)
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, r *git.Repo, path string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(r.Root, path))
	if err != nil {
		return "<missing>"
	}
	return string(b)
}

func status(t *testing.T, r *git.Repo) []git.Change {
	t.Helper()
	c, err := r.Status(ctx)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func files(cl *Changelists, id string) []string {
	if l := cl.find(id); l != nil {
		return l.Files
	}
	return nil
}

func TestChangelists(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	write(t, r, "b.txt", "b\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	write(t, r, "a.txt", "a2\n")
	write(t, r, "u.txt", "u\n")

	cl, err := Load(r.GitDir, status(t, r))
	if err != nil {
		t.Fatal(err)
	}
	if cl.Active != DefaultID || !reflect.DeepEqual(files(cl, DefaultID), []string{"a.txt"}) {
		t.Fatalf("initial = %+v", cl)
	}
	if _, err := os.Stat(filepath.Join(r.GitDir, "quickcommit", "changelists.json")); err != nil {
		t.Fatal("changelists not stored in the git dir")
	}

	// A new active list catches new changes.
	var feature string
	cl, err = Update(r.GitDir, status(t, r), func(cl *Changelists) error {
		feature, err = cl.Create("Feature", "", true)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	write(t, r, "b.txt", "b2\n")
	cl, _ = Load(r.GitDir, status(t, r))
	if !reflect.DeepEqual(files(cl, feature), []string{"b.txt"}) || !reflect.DeepEqual(files(cl, DefaultID), []string{"a.txt"}) {
		t.Fatalf("after new change: %+v", cl.Lists)
	}

	// Duplicate names are refused.
	if _, err := Update(r.GitDir, status(t, r), func(cl *Changelists) error { _, err := cl.Create("feature", "", false); return err }); err == nil {
		t.Fatal("duplicate name accepted")
	}

	// Move, including an unversioned file.
	cl, err = Update(r.GitDir, status(t, r), func(cl *Changelists) error { return cl.Move([]string{"a.txt", "u.txt"}, feature) })
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(files(cl, feature), []string{"a.txt", "b.txt", "u.txt"}) || len(files(cl, DefaultID)) != 0 {
		t.Fatalf("after move: %+v", cl.Lists)
	}

	// Committed (clean) files leave their list; when they change again they go to the active list.
	sh(t, r.Root, "git", "commit", "-qam", "commit a and b")
	cl, _ = Load(r.GitDir, status(t, r))
	if !reflect.DeepEqual(files(cl, feature), []string{"u.txt"}) {
		t.Fatalf("after commit: %+v", cl.Lists)
	}

	// Rename and delete.
	if _, err := Update(r.GitDir, nil, func(cl *Changelists) error { return cl.Rename(feature, "Renamed", "note") }); err != nil {
		t.Fatal(err)
	}
	cl, err = Update(r.GitDir, status(t, r), func(cl *Changelists) error { return cl.Delete(feature) })
	if err != nil {
		t.Fatal(err)
	}
	if cl.Active != DefaultID || len(cl.Lists) != 1 || !reflect.DeepEqual(files(cl, DefaultID), []string{"u.txt"}) {
		t.Fatalf("after delete: %+v", cl)
	}
	if _, err := Update(r.GitDir, nil, func(cl *Changelists) error { return cl.Delete(DefaultID) }); err == nil {
		t.Fatal("deleting the default list accepted")
	}
}

func TestShelveAndUnshelve(t *testing.T) {
	r := newRepo(t)
	write(t, r, "mod.txt", "1\n")
	write(t, r, "del.txt", "d\n")
	write(t, r, "keep.txt", "k\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	write(t, r, "mod.txt", "2\n")
	os.Remove(filepath.Join(r.Root, "del.txt"))
	write(t, r, "new.txt", "n\n")
	write(t, r, "added.txt", "a\n")
	sh(t, r.Root, "git", "add", "added.txt")
	write(t, r, "keep.txt", "k2\n")

	s, err := Shelve(ctx, r, ShelveOptions{Paths: []string{"mod.txt", "del.txt", "new.txt", "added.txt"}, Name: "wip"})
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Files) != 4 {
		t.Fatalf("shelved %d files", len(s.Files))
	}
	st := status(t, r)
	if len(st) != 1 || st[0].Path != "keep.txt" {
		t.Fatalf("after shelve, status = %+v", st)
	}
	if read(t, r, "mod.txt") != "1\n" || read(t, r, "new.txt") != "<missing>" {
		t.Fatal("shelved changes not rolled back")
	}

	list, err := ListShelves(r.GitDir)
	if err != nil || len(list) != 1 || list[0].Name != "wip" {
		t.Fatalf("list = %+v, %v", list, err)
	}
	v, err := ShelvedFileDiff(ctx, r, s.ID, "mod.txt")
	if err != nil || v.Diff == nil || v.Diff.Original != "1\n" || v.Diff.Modified != "2\n" {
		t.Fatalf("shelved diff = %+v, %v", v, err)
	}
	if err := RenameShelf(r.GitDir, s.ID, "renamed"); err != nil {
		t.Fatal(err)
	}

	// Unshelve one file.
	applied, err := Unshelve(ctx, r, s.ID, []string{"mod.txt"})
	if err != nil || !reflect.DeepEqual(applied, []string{"mod.txt"}) {
		t.Fatalf("unshelve one: %v %v", applied, err)
	}
	if read(t, r, "mod.txt") != "2\n" {
		t.Fatal("mod.txt not restored")
	}
	list, _ = ListShelves(r.GitDir)
	if len(list) != 1 || len(list[0].Files) != 3 || list[0].Name != "renamed" {
		t.Fatalf("after partial unshelve: %+v", list)
	}

	// A conflicting working tree keeps the shelf.
	write(t, r, "new.txt", "in the way\n")
	if _, err := Unshelve(ctx, r, s.ID, nil); err == nil {
		t.Fatal("unshelve onto a conflicting file succeeded")
	}
	if read(t, r, "del.txt") != "d\n" {
		t.Fatal("failed unshelve changed files")
	}
	os.Remove(filepath.Join(r.Root, "new.txt"))

	// The rest.
	if _, err := Unshelve(ctx, r, s.ID, nil); err != nil {
		t.Fatal(err)
	}
	got := map[string]git.Status{}
	for _, c := range status(t, r) {
		got[c.Path] = c.Status
	}
	want := map[string]git.Status{"mod.txt": git.StatusModified, "del.txt": git.StatusDeleted, "new.txt": git.StatusUntracked, "added.txt": git.StatusAdded, "keep.txt": git.StatusModified}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("after unshelve: %v", got)
	}
	if list, _ := ListShelves(r.GitDir); len(list) != 0 {
		t.Fatal("empty shelf entry not removed")
	}
}

func TestShelveDeleteAndPatch(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	write(t, r, "a.txt", "b\n")
	s, err := Shelve(ctx, r, ShelveOptions{Paths: []string{"a.txt"}})
	if err != nil {
		t.Fatal(err)
	}
	p, err := ShelfPatch(r.GitDir, s.ID)
	if err != nil || !strings.Contains(string(p), "+b") {
		t.Fatalf("patch = %s, %v", p, err)
	}
	if _, err := Shelve(ctx, r, ShelveOptions{Paths: []string{"a.txt"}}); err == nil {
		t.Fatal("shelving nothing succeeded")
	}
	if err := DeleteShelf(r.GitDir, s.ID); err != nil {
		t.Fatal(err)
	}
	if err := DeleteShelf(r.GitDir, "../x"); err == nil {
		t.Fatal("bad id accepted")
	}
	if list, _ := ListShelves(r.GitDir); len(list) != 0 {
		t.Fatal("entry not deleted")
	}
}

func TestMessages(t *testing.T) {
	dir := t.TempDir()
	RememberMessage(dir, "one")
	RememberMessage(dir, "two")
	RememberMessage(dir, "one")
	if got := Messages(dir); !reflect.DeepEqual(got, []string{"one", "two"}) {
		t.Fatalf("messages = %q", got)
	}
	if got := MergeMessages([]string{"a", "b"}, []string{"b", "c"}); !reflect.DeepEqual(got, []string{"a", "b", "c"}) {
		t.Fatalf("merged = %q", got)
	}
}

// tenLines is l1..l10, one per line.
func tenLines(edit map[int]string) string {
	var b strings.Builder
	for i := 1; i <= 10; i++ {
		if v, ok := edit[i]; ok {
			b.WriteString(v + "\n")
		} else {
			b.WriteString("l" + string(rune('0'+i%10)) + "\n")
		}
	}
	return b.String()
}

// selectHunks picks whole hunks of path by their index in its diff.
func selectHunks(t *testing.T, r *git.Repo, path string, idx ...int) git.FileSelection {
	t.Helper()
	for _, c := range status(t, r) {
		if c.Path != path {
			continue
		}
		fh, err := r.FileHunks(ctx, c)
		if err != nil {
			t.Fatal(err)
		}
		sel := git.FileSelection{Path: path, Hash: fh.Hash}
		for _, i := range idx {
			sel.Hunks = append(sel.Hunks, git.HunkSelection{ID: fh.Hunks[i].ID, All: true})
		}
		return sel
	}
	t.Fatalf("%s has no changes", path)
	return git.FileSelection{}
}

func TestShelveSelectedLines(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", tenLines(nil))
	write(t, r, "b.txt", "b\n")
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	// Two changes one unchanged line apart: the one left behind sits in the
	// shelved patch's context, so unshelving has to merge.
	both := tenLines(map[int]string{2: "A", 4: "B"})
	write(t, r, "a.txt", both)
	write(t, r, "b.txt", "b2\n")

	s, err := Shelve(ctx, r, ShelveOptions{Paths: []string{"b.txt", "a.txt"}, Partial: []git.FileSelection{selectHunks(t, r, "a.txt", 1)}, Name: "B"})
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Files) != 2 {
		t.Fatalf("shelved %+v", s.Files)
	}
	if got := read(t, r, "a.txt"); got != tenLines(map[int]string{2: "A"}) {
		t.Fatalf("a.txt after shelving B:\n%s", got)
	}
	if read(t, r, "b.txt") != "b\n" {
		t.Fatal("b.txt not rolled back")
	}
	v, err := ShelvedFileDiff(ctx, r, s.ID, "a.txt")
	if err != nil || v.Diff == nil || v.Diff.Original != tenLines(nil) || v.Diff.Modified != tenLines(map[int]string{4: "B"}) {
		t.Fatalf("shelved diff = %+v, %v", v, err)
	}

	if _, err := Unshelve(ctx, r, s.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got := read(t, r, "a.txt"); got != both {
		t.Fatalf("a.txt after unshelve:\n%s", got)
	}
	if read(t, r, "b.txt") != "b2\n" {
		t.Fatal("b.txt not restored")
	}
	if list, _ := ListShelves(r.GitDir); len(list) != 0 {
		t.Fatal("empty shelf entry not removed")
	}
}

func TestShelveSelectedLinesEdgeCases(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", tenLines(nil))
	sh(t, r.Root, "git", "add", ".")
	sh(t, r.Root, "git", "commit", "-qm", "init")
	write(t, r, "a.txt", tenLines(map[int]string{2: "A", 8: "B"}))

	// A selection made against an older diff is refused; nothing changes.
	stale := selectHunks(t, r, "a.txt", 1)
	write(t, r, "a.txt", tenLines(map[int]string{2: "A", 8: "B2"}))
	if _, err := Shelve(ctx, r, ShelveOptions{Partial: []git.FileSelection{stale}}); err == nil {
		t.Fatal("stale selection shelved")
	}
	if list, _ := ListShelves(r.GitDir); len(list) != 0 || read(t, r, "a.txt") != tenLines(map[int]string{2: "A", 8: "B2"}) {
		t.Fatal("failed shelve left changes behind")
	}

	// Unshelving onto lines changed since is a conflict and keeps the shelf.
	s, err := Shelve(ctx, r, ShelveOptions{Partial: []git.FileSelection{selectHunks(t, r, "a.txt", 1)}})
	if err != nil {
		t.Fatal(err)
	}
	write(t, r, "a.txt", tenLines(map[int]string{2: "A", 8: "C"}))
	if _, err := Unshelve(ctx, r, s.ID, nil); err == nil || !strings.Contains(err.Error(), "conflict") {
		t.Fatalf("conflicting unshelve: %v", err)
	}
	if read(t, r, "a.txt") != tenLines(map[int]string{2: "A", 8: "C"}) {
		t.Fatal("conflicting unshelve changed the file")
	}
	if list, _ := ListShelves(r.GitDir); len(list) != 1 {
		t.Fatal("shelf not kept")
	}

	// Every hunk selected: the whole file is shelved.
	write(t, r, "a.txt", tenLines(map[int]string{2: "A", 8: "B"}))
	if _, err := Shelve(ctx, r, ShelveOptions{Partial: []git.FileSelection{selectHunks(t, r, "a.txt", 0, 1)}}); err != nil {
		t.Fatal(err)
	}
	if read(t, r, "a.txt") != tenLines(nil) {
		t.Fatal("whole selection not rolled back")
	}

	// Part of a new file is refused.
	write(t, r, "new.txt", "x\n\ny\n")
	sel := selectHunks(t, r, "new.txt")
	sel.Hunks = []git.HunkSelection{{ID: selectHunks(t, r, "new.txt", 0).Hunks[0].ID, Lines: []int{0}}}
	if _, err := Shelve(ctx, r, ShelveOptions{Partial: []git.FileSelection{sel}}); err == nil {
		t.Fatal("part of a new file shelved")
	}
	if read(t, r, "new.txt") != "x\n\ny\n" {
		t.Fatal("refused shelve changed the new file")
	}
}
