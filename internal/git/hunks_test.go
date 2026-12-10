package git

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// commitEverything commits every file as the starting point of a test.
func commitEverything(t *testing.T, r *Repo) {
	t.Helper()
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-qm", "init")
}

func hunksOf(t *testing.T, r *Repo, path string) *FileHunks {
	t.Helper()
	c, ok := statusMap(t, r)[path]
	if !ok {
		t.Fatalf("%s is not changed", path)
	}
	fh, err := r.FileHunks(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	return fh
}

// pick selects hunks by index: nil lines means the whole hunk.
func pickHunks(fh *FileHunks, sel map[int][]int) FileSelection {
	fs := FileSelection{Path: fh.Path, Hash: fh.Hash}
	for i, lines := range sel {
		h := fh.Hunks[i]
		if lines == nil {
			fs.Hunks = append(fs.Hunks, HunkSelection{ID: h.ID, All: true})
		} else {
			fs.Hunks = append(fs.Hunks, HunkSelection{ID: h.ID, Lines: lines})
		}
	}
	return fs
}

func readWorktreeFile(t *testing.T, r *Repo, path string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(r.Root, path))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func numberedLines(n int, f string) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		fmt.Fprintf(&b, f+"\n", i)
	}
	return b.String()
}

func TestFileHunksParsesZeroContextDiff(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", numberedLines(20, "line %d"))
	commitEverything(t, r)
	content := strings.Replace(numberedLines(20, "line %d"), "line 2\n", "line 2 changed\n", 1)
	content = strings.Replace(content, "line 10\n", "", 1)
	content = strings.Replace(content, "line 15\n", "line 15\nnew a\nnew b\n", 1)
	write(t, r, "f.txt", content)

	fh := hunksOf(t, r, "f.txt")
	if !fh.Selectable || len(fh.Hunks) != 3 || fh.Hash == "" {
		t.Fatalf("hunks = %+v", fh)
	}
	h := fh.Hunks
	if h[0].OldStart != 2 || h[0].OldLines != 1 || h[0].NewStart != 2 || h[0].NewLines != 1 || len(h[0].Lines) != 2 {
		t.Errorf("hunk 0 = %+v", h[0])
	}
	if h[1].OldStart != 10 || h[1].OldLines != 1 || h[1].NewLines != 0 || h[1].Lines[0].Kind != "-" || h[1].Lines[0].OldLine != 10 {
		t.Errorf("hunk 1 = %+v", h[1])
	}
	if h[2].OldLines != 0 || h[2].NewStart != 15 || h[2].NewLines != 2 || h[2].Lines[1].Text != "new b" || h[2].Lines[1].NewLine != 16 {
		t.Errorf("hunk 2 = %+v", h[2])
	}
	// Same diff, same ids and hash.
	again := hunksOf(t, r, "f.txt")
	if again.Hash != fh.Hash || again.Hunks[1].ID != fh.Hunks[1].ID {
		t.Error("hunk ids are not stable")
	}
}

func TestFileHunksUntrackedAndBinary(t *testing.T) {
	r := newRepo(t)
	write(t, r, "keep.txt", "k\n")
	commitEverything(t, r)
	write(t, r, "new.txt", "a\nb\nc")
	write(t, r, "bin.dat", "a\x00b")

	fh := hunksOf(t, r, "new.txt")
	if !fh.Selectable || len(fh.Hunks) != 1 || len(fh.Hunks[0].Lines) != 3 || !fh.Hunks[0].Lines[2].NoEOL {
		t.Fatalf("untracked hunks = %+v", fh)
	}
	if staged := sh(t, r.Root, "git", "diff", "--cached", "--name-only"); staged != "" {
		t.Fatalf("reading an untracked diff touched the index: %q", staged)
	}
	bin := hunksOf(t, r, "bin.dat")
	if bin.Selectable || !bin.Binary {
		t.Fatalf("binary hunks = %+v", bin)
	}
}

func TestCommitPartialHunks(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", numberedLines(30, "L%d"))
	write(t, r, "other.txt", "o\n")
	commitEverything(t, r)
	work := strings.NewReplacer("L2\n", "two\n", "L15\n", "fifteen\n", "L28\n", "").Replace(numberedLines(30, "L%d"))
	write(t, r, "f.txt", work)
	write(t, r, "other.txt", "o2\n")

	fh := hunksOf(t, r, "f.txt")
	if len(fh.Hunks) != 3 {
		t.Fatalf("want 3 hunks, got %d", len(fh.Hunks))
	}
	_, err := r.Commit(ctx, CommitOptions{
		Message: "partial",
		Paths:   []string{"f.txt", "other.txt"},
		Partial: []FileSelection{pickHunks(fh, map[int][]int{0: nil, 2: nil})},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := strings.NewReplacer("L2\n", "two\n", "L28\n", "").Replace(numberedLines(30, "L%d"))
	files := headFiles(t, r)
	if files["f.txt"] != want || files["other.txt"] != "o2\n" {
		t.Fatalf("HEAD f.txt = %q", files["f.txt"])
	}
	if got := readWorktreeFile(t, r, "f.txt"); got != work {
		t.Fatal("working tree lost the uncommitted hunk")
	}
	if idx := sh(t, r.Root, "git", "show", ":f.txt"); idx != want {
		t.Fatalf("index f.txt should equal the new HEAD, got %q", idx)
	}
	if st := statusMap(t, r); st["f.txt"].Status != StatusModified || len(st) != 1 {
		t.Fatalf("status after partial commit: %+v", st)
	}
	rest := hunksOf(t, r, "f.txt")
	if len(rest.Hunks) != 1 || rest.Hunks[0].Lines[1].Text != "fifteen" {
		t.Fatalf("remaining hunks = %+v", rest.Hunks)
	}
}

func TestCommitPartialLines(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", "a\nb\nc\nd\n")
	commitEverything(t, r)
	write(t, r, "f.txt", "a\nB\nC\nX\nd\n")
	fh := hunksOf(t, r, "f.txt")
	// One hunk: -b -c +B +C +X. Take "-b", "+B" and "+X"; keep c.
	if len(fh.Hunks) != 1 || len(fh.Hunks[0].Lines) != 5 {
		t.Fatalf("hunks = %+v", fh.Hunks)
	}
	if _, err := r.Commit(ctx, CommitOptions{Message: "lines", Partial: []FileSelection{pickHunks(fh, map[int][]int{0: {0, 2, 4}})}}); err != nil {
		t.Fatal(err)
	}
	if got := headFiles(t, r)["f.txt"]; got != "a\nc\nB\nX\nd\n" {
		t.Fatalf("HEAD = %q", got)
	}
	if got := readWorktreeFile(t, r, "f.txt"); got != "a\nB\nC\nX\nd\n" {
		t.Fatalf("worktree = %q", got)
	}
}

func TestCommitPartialNewAndDeletedFiles(t *testing.T) {
	r := newRepo(t)
	write(t, r, "gone.txt", "1\n2\n3\n")
	commitEverything(t, r)
	os.Remove(filepath.Join(r.Root, "gone.txt"))
	write(t, r, "new.txt", "n1\nn2\nn3\nn4\n")
	write(t, r, "staged.txt", "s1\ns2\n")
	sh(t, r.Root, "git", "add", "staged.txt")

	sel := []FileSelection{
		pickHunks(hunksOf(t, r, "gone.txt"), map[int][]int{0: {1}}),   // delete only "2"
		pickHunks(hunksOf(t, r, "new.txt"), map[int][]int{0: {0, 2}}), // add n1, n3
		pickHunks(hunksOf(t, r, "staged.txt"), map[int][]int{0: {1}}), // add s2
	}
	if _, err := r.Commit(ctx, CommitOptions{Message: "partial files", Partial: sel}); err != nil {
		t.Fatal(err)
	}
	files := headFiles(t, r)
	if files["gone.txt"] != "1\n3\n" || files["new.txt"] != "n1\nn3\n" || files["staged.txt"] != "s2\n" {
		t.Fatalf("HEAD = %q", files)
	}
	st := statusMap(t, r)
	if st["gone.txt"].Status != StatusDeleted || st["new.txt"].Status != StatusModified || st["staged.txt"].Status != StatusModified {
		t.Fatalf("status = %+v", st)
	}
	if readWorktreeFile(t, r, "new.txt") != "n1\nn2\nn3\nn4\n" {
		t.Fatal("new.txt working copy changed")
	}
}

func TestCommitPartialInitialCommit(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "1\n2\n")
	fh := hunksOf(t, r, "a.txt")
	if _, err := r.Commit(ctx, CommitOptions{Message: "first", Partial: []FileSelection{pickHunks(fh, map[int][]int{0: {1}})}}); err != nil {
		t.Fatal(err)
	}
	if got := headFiles(t, r)["a.txt"]; got != "2\n" {
		t.Fatalf("HEAD = %q", got)
	}
}

func TestCommitPartialRefusesStaleSelection(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", "a\nb\n")
	commitEverything(t, r)
	write(t, r, "f.txt", "A\nb\n")
	fh := hunksOf(t, r, "f.txt")
	write(t, r, "f.txt", "A\nB\n")
	_, err := r.Commit(ctx, CommitOptions{Message: "stale", Partial: []FileSelection{pickHunks(fh, map[int][]int{0: nil})}})
	if !errors.Is(err, ErrDiffChanged) {
		t.Fatalf("stale selection: err = %v", err)
	}
	// A selection with only unknown hunk ids is refused too.
	_, err = r.Commit(ctx, CommitOptions{Message: "stale", Partial: []FileSelection{{Path: "f.txt", Hunks: []HunkSelection{{ID: "nope", All: true}}}}})
	if !errors.Is(err, ErrDiffChanged) {
		t.Fatalf("unknown hunk: err = %v", err)
	}
	if headFiles(t, r)["f.txt"] != "a\nb\n" {
		t.Fatal("HEAD changed")
	}
}

func TestCommitAuthorAndSignOff(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "1\n")
	if _, err := r.Commit(ctx, CommitOptions{Message: "first", Paths: []string{"a.txt"}, Author: "Someone Else <else@example.com>", SignOff: true}); err != nil {
		t.Fatal(err)
	}
	if got := sh(t, r.Root, "git", "log", "-1", "--format=%an <%ae>"); strings.TrimSpace(got) != "Someone Else <else@example.com>" {
		t.Fatalf("author = %q", got)
	}
	if got := sh(t, r.Root, "git", "log", "-1", "--format=%B"); !strings.Contains(got, "Signed-off-by: Test <test@example.com>") {
		t.Fatalf("message = %q", got)
	}
}

// TestPatchSelectionsExhaustively checks every subset of changed lines, for
// files with and without trailing newlines, both ways: committing the
// subset (forward) and rolling it back (reverse).
func TestPatchSelectionsExhaustively(t *testing.T) {
	cases := []struct{ name, head, work string }{
		{"replace", "a\nb\nc\n", "a\nB\nC\nc2\n"},
		{"two hunks", "1\n2\n3\n4\n5\n6\n", "0\n1\n2x\n3\n4\n6\n7\n"},
		{"head without eol", "a\nb", "a\nb\nc\n"},
		{"work without eol", "a\nb\n", "a\nB\nc"},
		{"both without eol", "a\nb", "a\nc"},
		{"eol only", "a\nb", "a\nb\n"},
		{"from empty", "", "x\ny"},
		{"to empty", "x\ny\n", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := newRepo(t)
			write(t, r, "keep", "k\n")
			write(t, r, "f", tc.head)
			commitEverything(t, r)
			write(t, r, "f", tc.work)
			fh := hunksOf(t, r, "f")
			type ref struct{ h, l int }
			var refs []ref
			for hi, h := range fh.Hunks {
				for li := range h.Lines {
					refs = append(refs, ref{hi, li})
				}
			}
			if len(refs) > 10 {
				t.Fatalf("too many lines: %d", len(refs))
			}
			for mask := 0; mask < 1<<len(refs); mask++ {
				selected := map[ref]bool{}
				sel := map[int][]int{}
				for i, rf := range refs {
					if mask&(1<<i) != 0 {
						selected[rf] = true
						sel[rf.h] = append(sel[rf.h], rf.l)
					}
				}
				fs := pickHunks(fh, sel)
				wantFwd, wantRev := expectSelection(fh, tc.head, tc.work, func(h, l int) bool { return selected[ref{h, l}] })

				// Forward: HEAD plus the selection, built in a temporary index.
				patch, _, err := fh.BuildPatch(fs.Hunks, true)
				if err != nil {
					t.Fatal(err)
				}
				got := tc.head
				if patch != nil {
					index, cleanup, err := r.tempIndex(ctx, true)
					if err != nil {
						t.Fatal(err)
					}
					env := []string{"GIT_INDEX_FILE=" + index}
					if _, err := r.gitWith(ctx, env, patch, "apply", "--cached", "--unidiff-zero", "-"); err != nil {
						cleanup()
						t.Fatalf("mask %b: forward patch failed: %v\n%s", mask, err, patch)
					}
					out, err := r.gitWith(ctx, env, nil, "cat-file", "blob", ":f")
					cleanup()
					if err != nil {
						got = "<missing>"
					} else {
						got = string(out)
					}
				}
				if got != wantFwd {
					t.Fatalf("mask %b forward: got %q want %q\n%s", mask, got, wantFwd, patch)
				}

				// Reverse: the working tree minus the selection.
				rpatch, _, err := fh.BuildPatch(fs.Hunks, false)
				if err != nil {
					t.Fatal(err)
				}
				got = tc.work
				if rpatch != nil {
					if _, err := r.gitWith(ctx, nil, rpatch, "apply", "-R", "--unidiff-zero", "-"); err != nil {
						t.Fatalf("mask %b: reverse patch failed: %v\n%s", mask, err, rpatch)
					}
					got = readWorktreeFile(t, r, "f")
					write(t, r, "f", tc.work)
				}
				if got != wantRev {
					t.Fatalf("mask %b reverse: got %q want %q\n%s", mask, got, wantRev, rpatch)
				}
			}
		})
	}
}

// expectSelection computes, independently of BuildPatch, the file content
// after committing the selected lines (forward) and after rolling them back
// (reverse). Within a hunk, removed lines come before added ones.
func expectSelection(fh *FileHunks, head, work string, selected func(h, l int) bool) (fwd, rev string) {
	type line struct {
		text  string
		noEOL bool
	}
	split := func(s string) []line {
		if s == "" {
			return nil
		}
		noEOL := !strings.HasSuffix(s, "\n")
		parts := strings.Split(strings.TrimSuffix(s, "\n"), "\n")
		out := make([]line, len(parts))
		for i, p := range parts {
			out[i] = line{p, noEOL && i == len(parts)-1}
		}
		return out
	}
	join := func(ls []line) string {
		var b strings.Builder
		for i, l := range ls {
			b.WriteString(l.text)
			if i < len(ls)-1 || !l.noEOL {
				b.WriteByte('\n')
			}
		}
		return b.String()
	}
	old, cur := split(head), split(work)

	// Forward walks HEAD; reverse walks the working tree.
	var f, r []line
	oi, ni := 0, 0
	for hi, h := range fh.Hunks {
		oldBefore := h.OldStart
		if h.OldLines > 0 {
			oldBefore--
		}
		newBefore := h.NewStart
		if h.NewLines > 0 {
			newBefore--
		}
		f = append(f, old[oi:oldBefore]...)
		r = append(r, cur[ni:newBefore]...)
		oi, ni = oldBefore, newBefore
		var added []line
		for li, l := range h.Lines {
			if l.Kind == "-" {
				if !selected(hi, li) {
					f = append(f, old[oi])
				} else {
					r = append(r, old[oi])
				}
				oi++
			} else {
				if selected(hi, li) {
					added = append(added, cur[ni])
				} else {
					r = append(r, cur[ni])
				}
				ni++
			}
		}
		f = append(f, added...)
	}
	f = append(f, old[oi:]...)
	r = append(r, cur[ni:]...)
	return join(f), join(r)
}

func TestRollbackPaths(t *testing.T) {
	r := newRepo(t)
	write(t, r, "mod.txt", "1\n")
	write(t, r, "del.txt", "d\n")
	write(t, r, "old.txt", "rename me\nwith enough content to detect\n")
	commitEverything(t, r)
	write(t, r, "mod.txt", "2\n")
	sh(t, r.Root, "git", "add", "mod.txt")
	write(t, r, "mod.txt", "3\n")
	os.Remove(filepath.Join(r.Root, "del.txt"))
	sh(t, r.Root, "git", "mv", "old.txt", "moved.txt")
	write(t, r, "added.txt", "a\n")
	write(t, r, "added2.txt", "a\n")
	sh(t, r.Root, "git", "add", "added.txt", "added2.txt")
	write(t, r, "dir/untracked.txt", "u\n")

	if err := r.RollbackPaths(ctx, []string{"mod.txt", "del.txt", "moved.txt", "added.txt", "dir/untracked.txt"}, false); err != nil {
		t.Fatal(err)
	}
	st := statusMap(t, r)
	if len(st) != 2 || st["added.txt"].Status != StatusUntracked || st["added2.txt"].Status != StatusAdded {
		t.Fatalf("status after rollback: %+v", st)
	}
	if readWorktreeFile(t, r, "mod.txt") != "1\n" || readWorktreeFile(t, r, "del.txt") != "d\n" || readWorktreeFile(t, r, "old.txt") == "" {
		t.Fatal("files not restored")
	}
	if _, err := os.Stat(filepath.Join(r.Root, "dir")); !os.IsNotExist(err) {
		t.Fatal("untracked file (and its empty directory) not deleted")
	}
	if _, err := os.Stat(filepath.Join(r.Root, "moved.txt")); !os.IsNotExist(err) {
		t.Fatal("renamed file not moved back")
	}
	// deleteAdded removes the file too.
	if err := r.RollbackPaths(ctx, []string{"added2.txt"}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(r.Root, "added2.txt")); !os.IsNotExist(err) {
		t.Fatal("added file not deleted")
	}
}

func TestRollbackRefusesConflicts(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", "base\n")
	commitEverything(t, r)
	sh(t, r.Root, "git", "checkout", "-qb", "other")
	write(t, r, "f.txt", "other\n")
	sh(t, r.Root, "git", "commit", "-qam", "other")
	sh(t, r.Root, "git", "checkout", "-q", "main")
	write(t, r, "f.txt", "main\n")
	sh(t, r.Root, "git", "commit", "-qam", "main")
	cmd := []string{"merge", "-q", "other"}
	_ = gitIgnoringErr(r, cmd...)
	if err := r.RollbackPaths(ctx, []string{"f.txt"}, false); err == nil {
		t.Fatal("rollback of a conflicted file accepted")
	}
}

// gitIgnoringErr runs git and ignores its exit status (for commands expected to fail).
func gitIgnoringErr(r *Repo, args ...string) error {
	_, err := r.Git(ctx, args...)
	return err
}

func TestRollbackHunksAndLines(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", numberedLines(20, "L%d"))
	commitEverything(t, r)
	work := strings.NewReplacer("L3\n", "three\n", "L12\n", "twelve\n").Replace(numberedLines(20, "L%d"))
	write(t, r, "f.txt", work)
	sh(t, r.Root, "git", "add", "f.txt")

	fh := hunksOf(t, r, "f.txt")
	if err := r.RollbackHunks(ctx, pickHunks(fh, map[int][]int{1: nil})); err != nil {
		t.Fatal(err)
	}
	if got := readWorktreeFile(t, r, "f.txt"); got != strings.Replace(numberedLines(20, "L%d"), "L3\n", "three\n", 1) {
		t.Fatalf("after hunk rollback: %q", got)
	}
	if idx := sh(t, r.Root, "git", "show", ":f.txt"); idx != work {
		t.Fatal("hunk rollback touched the index")
	}

	// Lines: of "-3 +three", roll back only the removal: 3 comes back, three stays.
	fh = hunksOf(t, r, "f.txt")
	if err := r.RollbackHunks(ctx, pickHunks(fh, map[int][]int{0: {0}})); err != nil {
		t.Fatal(err)
	}
	if got := readWorktreeFile(t, r, "f.txt"); got != strings.Replace(numberedLines(20, "L%d"), "L3\n", "L3\nthree\n", 1) {
		t.Fatalf("after line rollback: %q", got)
	}

	// Stale selections are refused.
	if err := r.RollbackHunks(ctx, pickHunks(fh, map[int][]int{0: nil})); !errors.Is(err, ErrDiffChanged) {
		t.Fatalf("stale rollback: %v", err)
	}
}

func TestRollbackRange(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", numberedLines(20, "L%d"))
	commitEverything(t, r)
	write(t, r, "f.txt", strings.NewReplacer("L3\n", "", "L12\n", "twelve\nmore\n").Replace(numberedLines(20, "L%d")))

	// Exact numbers of the second hunk: -12 +11,2.
	if err := r.RollbackRange(ctx, "f.txt", 12, 1, 11, 2); err != nil {
		t.Fatal(err)
	}
	if got := readWorktreeFile(t, r, "f.txt"); got != strings.Replace(numberedLines(20, "L%d"), "L3\n", "", 1) {
		t.Fatalf("after range rollback: %q", got)
	}
	// Overlap: the deletion after line 2.
	if err := r.RollbackRange(ctx, "f.txt", 3, 1, 2, 0); err != nil {
		t.Fatal(err)
	}
	if len(statusMap(t, r)) != 0 {
		t.Fatal("file still changed")
	}
	if err := r.RollbackRange(ctx, "f.txt", 1, 1, 1, 1); err == nil {
		t.Fatal("rollback of an unchanged file accepted")
	}
}

func TestRollbackWholeNewFileByHunks(t *testing.T) {
	r := newRepo(t)
	write(t, r, "k", "k\n")
	commitEverything(t, r)
	write(t, r, "new.txt", "a\nb\n")
	fh := hunksOf(t, r, "new.txt")
	// Part of it: the file stays, shorter.
	if err := r.RollbackHunks(ctx, pickHunks(fh, map[int][]int{0: {0}})); err != nil {
		t.Fatal(err)
	}
	if readWorktreeFile(t, r, "new.txt") != "b\n" {
		t.Fatal("partial rollback of a new file")
	}
	fh = hunksOf(t, r, "new.txt")
	if err := r.RollbackHunks(ctx, pickHunks(fh, map[int][]int{0: nil})); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(r.Root, "new.txt")); !os.IsNotExist(err) {
		t.Fatal("whole rollback of a new file should delete it")
	}
}

func TestCreatePatchAppliesBack(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", "a\nb\nc\n")
	write(t, r, "bin.dat", "x\x00y")
	commitEverything(t, r)
	write(t, r, "f.txt", "A\nb\nC\n")
	write(t, r, "bin.dat", "x\x00z")
	write(t, r, "new.txt", "n\n")

	fh := hunksOf(t, r, "f.txt")
	patch, err := r.SelectionPatch(ctx, []string{"bin.dat", "new.txt"}, []FileSelection{pickHunks(fh, map[int][]int{1: nil})})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(patch), "GIT binary patch") || !strings.Contains(string(patch), "+C") || strings.Contains(string(patch), "+A") {
		t.Fatalf("patch = %s", patch)
	}
	if err := r.RollbackPaths(ctx, []string{"f.txt", "bin.dat", "new.txt"}, true); err != nil {
		t.Fatal(err)
	}
	if err := r.ApplyWorktreePatch(ctx, patch, WorktreeApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	if readWorktreeFile(t, r, "f.txt") != "a\nb\nC\n" || readWorktreeFile(t, r, "bin.dat") != "x\x00z" || readWorktreeFile(t, r, "new.txt") != "n\n" {
		t.Fatal("patch did not reproduce the selection")
	}
}

func TestFilePatchesRoundTrip(t *testing.T) {
	r := newRepo(t)
	write(t, r, "mod.txt", "1\n")
	write(t, r, "del.txt", "d\n")
	write(t, r, "bin.dat", "\x00\x01")
	commitEverything(t, r)
	write(t, r, "mod.txt", "2\n")
	os.Remove(filepath.Join(r.Root, "del.txt"))
	write(t, r, "bin.dat", "\x00\x02")
	write(t, r, "new dir/new.txt", "n\n")

	paths := []string{"mod.txt", "del.txt", "bin.dat", "new dir/new.txt", "unchanged.txt"}
	patches, err := r.ChangePatches(ctx, paths)
	if err != nil {
		t.Fatal(err)
	}
	if len(patches) != 4 {
		t.Fatalf("got %d patches", len(patches))
	}
	base := r.HeadOidOrEmpty(ctx)
	var all []byte
	for _, p := range patches {
		all = append(all, p.Patch...)
		d, err := r.PatchedContent(ctx, base, p.Patch, p.Change)
		if err != nil {
			t.Fatal(err)
		}
		switch p.Change.Path {
		case "mod.txt":
			if d.Original != "1\n" || d.Modified != "2\n" {
				t.Errorf("mod.txt content = %+v", d)
			}
		case "new dir/new.txt":
			if d.Original != "" || d.Modified != "n\n" {
				t.Errorf("new.txt content = %+v", d)
			}
		case "bin.dat":
			if !d.Binary {
				t.Error("bin.dat not binary")
			}
		}
	}
	if err := r.RollbackPaths(ctx, paths, true); err != nil {
		t.Fatal(err)
	}
	if len(statusMap(t, r)) != 0 {
		t.Fatal("rollback left changes")
	}
	if err := r.ApplyWorktreePatch(ctx, all, WorktreeApplyOptions{Check: true}); err != nil {
		t.Fatal(err)
	}
	if err := r.ApplyWorktreePatch(ctx, all, WorktreeApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	st := statusMap(t, r)
	if len(st) != 4 || readWorktreeFile(t, r, "bin.dat") != "\x00\x02" || readWorktreeFile(t, r, "new dir/new.txt") != "n\n" {
		t.Fatalf("status after re-applying: %+v", st)
	}
	// Applying again fails and changes nothing.
	if err := r.ApplyWorktreePatch(ctx, all, WorktreeApplyOptions{}); err == nil {
		t.Fatal("applying twice succeeded")
	}
}

func TestAddIgnoreDeleteAndMessages(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	commitEverything(t, r)
	sh(t, r.Root, "git", "commit", "-q", "--allow-empty", "-m", "second\n\nbody")
	sh(t, r.Root, "git", "commit", "-q", "--allow-empty", "-m", "init")

	msgs, err := r.RecentCommitMessages(ctx, 10)
	if err != nil || len(msgs) != 2 || msgs[0] != "init" || msgs[1] != "second\n\nbody" {
		t.Fatalf("messages = %q, %v", msgs, err)
	}

	write(t, r, "new.txt", "n\n")
	if err := r.AddPaths(ctx, []string{"new.txt"}); err != nil {
		t.Fatal(err)
	}
	if st := statusMap(t, r); st["new.txt"].Status != StatusAdded {
		t.Fatalf("after add: %+v", st)
	}

	write(t, r, "build/out.bin", "x")
	write(t, r, "weird #[name]*.txt", "x")
	write(t, r, "keep #[name]x.txt", "x")
	if err := r.IgnorePaths([]string{"build/", "weird #[name]*.txt"}); err != nil {
		t.Fatal(err)
	}
	if err := r.IgnorePaths([]string{"build/"}); err != nil {
		t.Fatal(err)
	}
	st := statusMap(t, r)
	if _, ok := st["build/out.bin"]; ok {
		t.Error("build/ not ignored")
	}
	if _, ok := st["weird #[name]*.txt"]; ok {
		t.Error("weird file not ignored")
	}
	if _, ok := st["keep #[name]x.txt"]; !ok {
		t.Error("pattern matched more than the file")
	}
	if strings.Count(readWorktreeFile(t, r, ".gitignore"), "/build/") != 1 {
		t.Error("duplicate .gitignore entry")
	}

	if err := r.DeleteWorktreeFiles([]string{"a.txt"}); err != nil {
		t.Fatal(err)
	}
	if st := statusMap(t, r); st["a.txt"].Status != StatusDeleted {
		t.Fatalf("after delete: %+v", st)
	}
	if err := r.DeleteWorktreeFiles([]string{"../outside"}); err == nil {
		t.Fatal("deleting outside the repository accepted")
	}
}

func TestExcludePaths(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	commitEverything(t, r)
	write(t, r, "local/x.txt", "x")
	write(t, r, "notes.md", "n")
	write(t, r, "keep.md", "k")
	// The info directory may be missing (e.g. a template without it).
	if err := os.RemoveAll(filepath.Join(r.GitDir, "info")); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := r.ExcludePaths(ctx, []string{"local/", "notes.md"}); err != nil {
			t.Fatal(err)
		}
	}
	st := statusMap(t, r)
	if _, ok := st["local/x.txt"]; ok {
		t.Error("local/ not excluded")
	}
	if _, ok := st["notes.md"]; ok {
		t.Error("notes.md not excluded")
	}
	if _, ok := st["keep.md"]; !ok {
		t.Error("keep.md excluded")
	}
	b, err := os.ReadFile(filepath.Join(r.GitDir, "info", "exclude"))
	if err != nil {
		t.Fatal(err)
	}
	if got := string(b); got != "/local/\n/notes.md\n" {
		t.Errorf("exclude = %q", got)
	}
	if _, err := os.Stat(filepath.Join(r.Root, ".gitignore")); err == nil {
		t.Error(".gitignore written")
	}

	// A linked worktree uses the main repository's exclude file.
	wt := filepath.Join(t.TempDir(), "wt")
	sh(t, r.Root, "git", "worktree", "add", "-q", wt)
	w, err := Open(ctx, wt)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.ExcludePaths(ctx, []string{"wt-only.txt"}); err != nil {
		t.Fatal(err)
	}
	b, _ = os.ReadFile(filepath.Join(r.GitDir, "info", "exclude"))
	if !strings.Contains(string(b), "/wt-only.txt\n") {
		t.Errorf("worktree exclude went elsewhere: %q", b)
	}
}

func TestFillChangeTimes(t *testing.T) {
	r := newRepo(t)
	write(t, r, "keep.txt", "k\n")
	write(t, r, "mod.txt", "m\n")
	write(t, r, "gone.txt", "g\n")
	write(t, r, "dir/sub/deep.txt", "d\n")
	commitEverything(t, r)
	start := time.Now().Add(-2 * time.Second).UnixMilli() // file systems round times
	write(t, r, "mod.txt", "changed\n")
	write(t, r, "new.txt", "n\n")
	os.Remove(filepath.Join(r.Root, "gone.txt"))
	os.RemoveAll(filepath.Join(r.Root, "dir")) // the folder is gone too
	future := time.Now().Add(time.Hour)
	write(t, r, "later.txt", "l\n")
	os.Chtimes(filepath.Join(r.Root, "later.txt"), future, future)

	changes, err := r.Status(ctx)
	if err != nil {
		t.Fatal(err)
	}
	r.FillChangeTimes(changes)
	got := map[string]int64{}
	for _, c := range changes {
		got[c.Path] = c.Time
	}
	for _, p := range []string{"mod.txt", "new.txt", "gone.txt", "dir/sub/deep.txt"} {
		if got[p] < start {
			t.Errorf("%s: time %d is before the change (%d)", p, got[p], start)
		}
	}
	// The later of the modification and status-change times.
	if got["later.txt"] != future.UnixMilli() {
		t.Errorf("later.txt: time %d, want its modification time %d", got["later.txt"], future.UnixMilli())
	}
	if _, ok := got["keep.txt"]; ok {
		t.Error("unchanged file listed")
	}
}
