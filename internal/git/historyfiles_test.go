package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

// hfCommit commits everything with a message.
func hfCommit(t *testing.T, r *Repo, msg string) string {
	t.Helper()
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-qm", msg)
	return strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD"))
}

func TestListProjectFiles(t *testing.T) {
	r := newRepo(t)
	write(t, r, ".gitignore", "*.log\nbuild/\n")
	write(t, r, "a.txt", "a\n")
	write(t, r, "dir/b.go", "package b\n")
	hfCommit(t, r, "init")
	write(t, r, "new.txt", "n\n")
	write(t, r, "debug.log", "ignored\n")
	write(t, r, "build/out.bin", "ignored\n")
	write(t, r, "dir/sub/ünï.txt", "u\n")
	os.Remove(filepath.Join(r.Root, "a.txt")) // deleted but still tracked

	nested := filepath.Join(r.Root, "vendor", "lib")
	os.MkdirAll(nested, 0o755)
	sh(t, nested, "git", "init", "-q")
	os.WriteFile(filepath.Join(nested, "x.txt"), []byte("x"), 0o644)

	pf, err := r.ListProjectFiles(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{".gitignore", "a.txt", "dir/b.go", "dir/sub/ünï.txt", "new.txt"}
	if !reflect.DeepEqual(pf.Files, want) {
		t.Fatalf("files = %q, want %q", pf.Files, want)
	}
	if !reflect.DeepEqual(pf.Submodules, []string{"vendor/lib"}) {
		t.Fatalf("submodules = %q", pf.Submodules)
	}
}

func TestListProjectFilesAddedThenDeleted(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	write(t, r, "old.txt", "o\n")
	hfCommit(t, r, "init")
	write(t, r, "new.txt", "n\n")
	write(t, r, "kept.txt", "k\n")
	sh(t, r.Root, "git", "add", "new.txt", "kept.txt")
	sh(t, r.Root, "git", "mv", "old.txt", "moved.txt")
	os.Remove(filepath.Join(r.Root, "new.txt"))   // added, then deleted: gone
	os.Remove(filepath.Join(r.Root, "moved.txt")) // renamed, then deleted: the new path is gone too
	os.Remove(filepath.Join(r.Root, "a.txt"))     // deleted but in HEAD: still listed
	pf, err := r.ListProjectFiles(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"a.txt", "kept.txt"}; !reflect.DeepEqual(pf.Files, want) {
		t.Fatalf("files = %q, want %q", pf.Files, want)
	}

	unborn := newRepo(t)
	write(t, unborn, "x.txt", "x\n")
	write(t, unborn, "y.txt", "y\n")
	sh(t, unborn.Root, "git", "add", "x.txt", "y.txt")
	os.Remove(filepath.Join(unborn.Root, "x.txt"))
	if pf, err = unborn.ListProjectFiles(ctx, false); err != nil {
		t.Fatal(err)
	}
	if want := []string{"y.txt"}; !reflect.DeepEqual(pf.Files, want) {
		t.Fatalf("without commits: files = %q, want %q", pf.Files, want)
	}
}

func TestListProjectFilesIgnoredDotDirs(t *testing.T) {
	r := newRepo(t)
	write(t, r, ".gitignore", ".idea/\n.cache\nbuild/\n*.log\n")
	write(t, r, "a.txt", "a\n")
	write(t, r, ".github/ci.yml", "on: push\n")
	hfCommit(t, r, "init")
	write(t, r, ".idea/workspace.xml", "x")
	write(t, r, ".idea/sub/deep.xml", "x")
	write(t, r, "pkg/.cache/c.bin", "x")
	write(t, r, "build/out.bin", "x")       // ignored, not a "." folder
	write(t, r, "build/.hidden/x.txt", "x") // inside an ignored folder that isn't shown
	write(t, r, ".github/debug.log", "x")   // an ignored file, not a folder
	wt := filepath.Join(r.Root, ".idea", "wt")
	os.MkdirAll(wt, 0o755)
	sh(t, wt, "git", "init", "-q")
	os.WriteFile(filepath.Join(wt, "x.txt"), []byte("x"), 0o644)

	pf, err := r.ListProjectFiles(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{".github/ci.yml", ".gitignore", "a.txt"}; !reflect.DeepEqual(pf.Files, want) || len(pf.IgnoredDirs) != 0 {
		t.Fatalf("without: files = %q, ignored dirs = %q", pf.Files, pf.IgnoredDirs)
	}

	pf, err = r.ListProjectFiles(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{".github/ci.yml", ".gitignore", ".idea/sub/deep.xml", ".idea/workspace.xml", "a.txt", "pkg/.cache/c.bin"}
	if !reflect.DeepEqual(pf.Files, want) {
		t.Fatalf("files = %q, want %q", pf.Files, want)
	}
	if want := []string{".idea", "pkg/.cache"}; !reflect.DeepEqual(pf.IgnoredDirs, want) {
		t.Fatalf("ignored dirs = %q, want %q", pf.IgnoredDirs, want)
	}
	if !reflect.DeepEqual(pf.Submodules, []string{".idea/wt"}) {
		t.Fatalf("submodules = %q", pf.Submodules)
	}
	if pf.IgnoredTruncated {
		t.Fatal("truncated")
	}
}

func TestListProjectFilesTrackedDotDirs(t *testing.T) {
	r := newRepo(t)
	write(t, r, ".gitignore", ".idea/\n")
	write(t, r, ".github/workflows/ci.yml", "on: push\n")
	write(t, r, "pkg/.conf/.local/a.yml", "a\n")
	write(t, r, "a.txt", "a\n")
	hfCommit(t, r, "init")
	write(t, r, ".claude/notes.md", "x") // untracked, not ignored: not in git
	write(t, r, ".idea/workspace.xml", "x")
	pf, err := r.ListProjectFiles(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{".github", "pkg/.conf", "pkg/.conf/.local"}; !reflect.DeepEqual(pf.TrackedDotDirs, want) {
		t.Fatalf("tracked dot dirs = %q, want %q", pf.TrackedDotDirs, want)
	}
}

func TestIsDirectory(t *testing.T) {
	r := newRepo(t)
	write(t, r, "d/f.txt", "1\n")
	hfCommit(t, r, "init")
	for path, want := range map[string]bool{"": true, "d": true, "d/f.txt": false, "missing": false} {
		if got, err := r.IsDirectory(ctx, path); err != nil || got != want {
			t.Errorf("IsDirectory(%q) = %v, %v; want %v", path, got, err, want)
		}
	}
	os.RemoveAll(filepath.Join(r.Root, "d"))
	if got, _ := r.IsDirectory(ctx, "d"); !got {
		t.Error("a directory deleted from disk is still a directory at HEAD")
	}
	if _, err := r.IsDirectory(ctx, "../x"); err == nil {
		t.Error("expected an error for a path outside the repository")
	}
}

func TestWorktreeLineChanges(t *testing.T) {
	r := newRepo(t)
	write(t, r, "f.txt", "1\n2\n3\n4\n5\n6\n7\n8\n")
	hfCommit(t, r, "init")
	// modify line 2, delete lines 4-5, add two lines after 8
	write(t, r, "f.txt", "1\nTWO\n3\n6\n7\n8\n9\n10\n")
	got, err := r.WorktreeLineChanges(ctx, "f.txt")
	if err != nil {
		t.Fatal(err)
	}
	want := []GutterChange{
		{OldStart: 2, OldLines: 1, NewStart: 2, NewLines: 1, Kind: "modified", OldText: "2\n"},
		{OldStart: 4, OldLines: 2, NewStart: 3, NewLines: 0, Kind: "deleted", OldText: "4\n5\n"},
		{OldStart: 8, OldLines: 0, NewStart: 7, NewLines: 2, Kind: "added", OldText: ""},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("changes\n got %+v\nwant %+v", got, want)
	}

	// Lines map back onto HEAD's version.
	for line, old := range map[int]int{1: 1, 2: 2, 3: 3, 4: 6, 6: 8, 7: 8, 8: 8} {
		if m := MapLineToOld(got, line); m != old {
			t.Errorf("MapLineToOld(%d) = %d, want %d", line, m, old)
		}
	}

	// Untracked files and unchanged files have no markers.
	write(t, r, "u.txt", "u\n")
	for _, p := range []string{"u.txt", "missing.txt"} {
		if c, err := r.WorktreeLineChanges(ctx, p); err != nil || len(c) != 0 {
			t.Errorf("%s: %+v, %v", p, c, err)
		}
	}
	// A file deleted from disk is one deleted block.
	os.Remove(filepath.Join(r.Root, "f.txt"))
	c, err := r.WorktreeLineChanges(ctx, "f.txt")
	if err != nil || len(c) != 1 || c[0].Kind != "deleted" || c[0].OldLines != 8 {
		t.Fatalf("deleted file: %+v, %v", c, err)
	}
}

func TestBlameFile(t *testing.T) {
	r := newRepo(t)
	write(t, r, "old.txt", "a\nb\nc\nd\n")
	first := hfCommit(t, r, "one")
	sh(t, r.Root, "git", "mv", "old.txt", "new.txt")
	hfCommit(t, r, "rename")
	write(t, r, "new.txt", "a\nB\nc\nd\n")
	third := hfCommit(t, r, "three")
	write(t, r, "new.txt", "a\nB\nc\nd\nwork\n")

	b, err := r.BlameFile(ctx, Worktree, "new.txt")
	if err != nil {
		t.Fatal(err)
	}
	if b.Lines != 5 {
		t.Fatalf("lines = %d", b.Lines)
	}
	want := []BlameChunk{
		{Hash: first, Start: 1, Count: 1, OrigStart: 1, Path: "old.txt"},
		{Hash: third, Start: 2, Count: 1, OrigStart: 2, Path: "new.txt"},
		{Hash: first, Start: 3, Count: 2, OrigStart: 3, Path: "old.txt"},
		{Hash: hfUncommittedHash, Start: 5, Count: 1, OrigStart: 5, Path: "new.txt"},
	}
	if !reflect.DeepEqual(b.Chunks, want) {
		t.Fatalf("chunks\n got %+v\nwant %+v", b.Chunks, want)
	}
	c3 := b.Commits[third]
	if c3.Summary != "three" || c3.Author != "Test" || c3.AuthorMail != "test@example.com" || c3.AuthorTime == 0 || c3.PreviousPath != "new.txt" || c3.Previous == "" {
		t.Fatalf("commit three: %+v", c3)
	}
	if c1 := b.Commits[first]; !c1.Boundary || c1.Previous != "" {
		t.Fatalf("root commit: %+v", c1)
	}
	if !b.Commits[hfUncommittedHash].Uncommitted {
		t.Fatal("working tree lines are uncommitted")
	}

	// Annotate the previous revision of line 2: the parent of "three",
	// following the rename back to old.txt in the first commit.
	prev, err := r.BlameFile(ctx, c3.Previous, c3.PreviousPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(prev.Chunks) != 1 || prev.Chunks[0].Hash != first || prev.Chunks[0].Count != 4 || prev.Chunks[0].Path != "old.txt" {
		t.Fatalf("previous revision: %+v", prev.Chunks)
	}

	if _, err := r.BlameFile(ctx, Worktree, "untracked.txt"); err == nil {
		t.Fatal("expected an error for a file git doesn't know")
	}
	if _, err := r.BlameFile(ctx, "--evil", "new.txt"); err == nil {
		t.Fatal("expected an error for an option-like revision")
	}
}

func TestFindInFilesGitGrep(t *testing.T) {
	r := newRepo(t)
	write(t, r, ".gitignore", "*.log\n")
	write(t, r, "a.go", "package a\n\nfunc Hello() {}\n// hello again, HELLO\n")
	write(t, r, "dir/b.txt", "say héllo hello\n")
	write(t, r, "bin.dat", "hello\x00binary\n")
	hfCommit(t, r, "init")
	write(t, r, "untracked.txt", "hello untracked\n")
	write(t, r, "x.log", "hello ignored\n")

	res, err := r.findGitGrep(ctx, FindOptions{Query: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	paths := []string{}
	for _, f := range res.Files {
		paths = append(paths, f.Path)
	}
	if !reflect.DeepEqual(paths, []string{"a.go", "dir/b.txt", "untracked.txt"}) {
		t.Fatalf("paths = %q", paths)
	}
	if res.Total != 4 || res.Engine != "git grep" {
		t.Fatalf("total = %d engine %q", res.Total, res.Engine)
	}
	l := res.Files[0].Lines[1]
	if l.Line != 4 || !reflect.DeepEqual(l.Ranges, []FindRange{{3, 8}, {16, 21}}) {
		t.Fatalf("a.go line: %+v", l)
	}
	// Ranges are UTF-16 columns: "héllo" is 5 units, so the second "hello" starts at 10.
	if b := res.Files[1].Lines[0]; !reflect.DeepEqual(b.Ranges, []FindRange{{10, 15}}) {
		t.Fatalf("b.txt ranges %+v", b.Ranges)
	}

	res, _ = r.findGitGrep(ctx, FindOptions{Query: "Hello", CaseSensitive: true, WholeWord: true})
	if res.Total != 1 || res.Files[0].Lines[0].Line != 3 {
		t.Fatalf("case-sensitive: %+v", res)
	}
	res, _ = r.findGitGrep(ctx, FindOptions{Query: "func [A-Z]\\w*", Regex: true})
	if res.Total != 1 || !reflect.DeepEqual(res.Files[0].Lines[0].Ranges, []FindRange{{0, 10}}) {
		t.Fatalf("regex: %+v", res)
	}
	res, _ = r.findGitGrep(ctx, FindOptions{Query: "hello", MaxResults: 2})
	if res.Total != 2 || !res.Truncated {
		t.Fatalf("limit: total %d truncated %v", res.Total, res.Truncated)
	}
	res, err = r.findGitGrep(ctx, FindOptions{Query: "nothing-matches-this"})
	if err != nil || res.Total != 0 {
		t.Fatalf("no match: %+v %v", res, err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := r.findGitGrep(cancelled, FindOptions{Query: "hello"}); err == nil {
		t.Fatal("a cancelled search fails")
	}
}

func TestFindInFilesRipgrep(t *testing.T) {
	rg, err := exec.LookPath("rg")
	if err != nil {
		t.Skip("ripgrep is not on PATH")
	}
	r := newRepo(t)
	write(t, r, ".gitignore", "*.log\n")
	write(t, r, "a.go", "// hello, HELLO\n")
	write(t, r, "x.log", "hello\n")
	hfCommit(t, r, "init")
	res, err := r.findRipgrep(ctx, rg, FindOptions{Query: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Files) != 1 || res.Files[0].Path != "a.go" || !reflect.DeepEqual(res.Files[0].Lines[0].Ranges, []FindRange{{3, 8}, {10, 15}}) {
		t.Fatalf("rg: %+v", res)
	}
}

func TestClipLongLine(t *testing.T) {
	line := strings.Repeat("é", 300) + "needle" + strings.Repeat("x", 600)
	start := strings.Index(line, "needle")
	text, ranges := hfClipLine([]byte(line), [][2]int{{start, start + 6}})
	if len(ranges) != 1 || []rune(text)[0] != '…' {
		t.Fatalf("clip: %q %+v", text, ranges)
	}
	u16 := []rune(text) // all BMP, so runes == UTF-16 units
	if got := string(u16[ranges[0].Start:ranges[0].End]); got != "needle" {
		t.Fatalf("range points at %q", got)
	}
}

func TestHistoryOfPath(t *testing.T) {
	r := newRepo(t)
	write(t, r, "src/old.txt", "1\n")
	c1 := hfCommit(t, r, "add")
	sh(t, r.Root, "git", "mv", "src/old.txt", "src/new.txt")
	c2 := hfCommit(t, r, "rename")
	write(t, r, "src/new.txt", "2\n")
	write(t, r, "other.txt", "o\n")
	c3 := hfCommit(t, r, "edit")

	h, err := r.HistoryOfPath(ctx, "src/new.txt", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if h.IsDir || h.More || len(h.Revisions) != 3 {
		t.Fatalf("history: %+v", h)
	}
	got := []PathRevision{}
	for _, rev := range h.Revisions {
		got = append(got, PathRevision{Hash: rev.Hash, Path: rev.Path, OldPath: rev.OldPath, Status: rev.Status})
	}
	want := []PathRevision{
		{Hash: c3, Path: "src/new.txt", Status: StatusModified},
		{Hash: c2, Path: "src/new.txt", OldPath: "src/old.txt", Status: StatusRenamed},
		{Hash: c1, Path: "src/old.txt", Status: StatusAdded},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("revisions\n got %+v\nwant %+v", got, want)
	}
	if h.Revisions[0].Subject != "edit" || h.Revisions[0].Author != "Test" || len(h.Revisions[0].Parents) != 1 {
		t.Fatalf("commit info: %+v", h.Revisions[0])
	}

	page, _ := r.HistoryOfPath(ctx, "src/new.txt", 1, 1)
	if len(page.Revisions) != 1 || page.Revisions[0].Hash != c2 || !page.More {
		t.Fatalf("page: %+v", page)
	}

	dir, err := r.HistoryOfPath(ctx, "src", 0, 0)
	if err != nil || !dir.IsDir || len(dir.Revisions) != 3 {
		t.Fatalf("dir: %+v %v", dir, err)
	}
	all, _ := r.HistoryOfPath(ctx, "", 0, 0)
	if len(all.Revisions) != 3 {
		t.Fatalf("root: %+v", all)
	}
	other, _ := r.HistoryOfPath(ctx, "other.txt", 0, 0)
	if len(other.Revisions) != 1 || other.Revisions[0].Hash != c3 {
		t.Fatalf("other: %+v", other)
	}

	changes, err := r.PathChangesInCommit(ctx, c3, "src")
	if err != nil || !reflect.DeepEqual(changes, []PathChange{{Path: "src/new.txt", Status: StatusModified}}) {
		t.Fatalf("changes in c3 under src: %+v %v", changes, err)
	}
	changes, _ = r.PathChangesInCommit(ctx, c3, "")
	if len(changes) != 2 {
		t.Fatalf("changes in c3: %+v", changes)
	}
	changes, _ = r.PathChangesInCommit(ctx, c1, "")
	if !reflect.DeepEqual(changes, []PathChange{{Path: "src/old.txt", Status: StatusAdded}}) {
		t.Fatalf("root commit changes: %+v", changes)
	}
	changes, _ = r.PathChangesInCommit(ctx, c2, "")
	if !reflect.DeepEqual(changes, []PathChange{{Path: "src/new.txt", OldPath: "src/old.txt", Status: StatusRenamed}}) {
		t.Fatalf("rename changes: %+v", changes)
	}
}

func TestPathChangesBetweenAndCompareRefs(t *testing.T) {
	r := newRepo(t)
	write(t, r, "a.txt", "a\n")
	write(t, r, "b.txt", "b\n")
	hfCommit(t, r, "base")
	sh(t, r.Root, "git", "checkout", "-q", "-b", "feature")
	write(t, r, "feature.txt", "f\n")
	hfCommit(t, r, "feature work")
	sh(t, r.Root, "git", "checkout", "-q", "main")
	write(t, r, "a.txt", "a2\n")
	hfCommit(t, r, "main work")

	three, err := r.CompareRefs(ctx, "main", "feature", true)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(three.Files, []PathChange{{Path: "feature.txt", Status: StatusAdded}}) {
		t.Fatalf("main...feature: %+v", three.Files)
	}
	base := strings.TrimSpace(sh(t, r.Root, "git", "merge-base", "main", "feature"))
	if three.Base != base {
		t.Fatalf("base %s, want %s", three.Base, base)
	}
	two, _ := r.CompareRefs(ctx, "main", "feature", false)
	if two.Base != "main" || len(two.Files) != 2 {
		t.Fatalf("main..feature: %+v", two)
	}

	write(t, r, "b.txt", "b2\n")
	wt, err := r.PathChangesBetween(ctx, "feature", Worktree, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(wt) != 3 { // a.txt modified, b.txt modified, feature.txt deleted
		t.Fatalf("feature vs worktree: %+v", wt)
	}
	only, _ := r.PathChangesBetween(ctx, "feature", Worktree, "b.txt")
	if !reflect.DeepEqual(only, []PathChange{{Path: "b.txt", Status: StatusModified}}) {
		t.Fatalf("limited to b.txt: %+v", only)
	}
	if _, err := r.PathChangesBetween(ctx, "-x", Worktree, ""); err == nil {
		t.Fatal("option-like revisions are refused")
	}

	refs, err := r.RefChoices(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(refs, []RefChoice{{Name: "feature", Kind: RefBranch}, {Name: "main", Kind: RefBranch, Current: true}}) {
		t.Fatalf("refs: %+v", refs)
	}
	if h, err := r.ResolveCommitish(ctx, "feature~1"); err != nil || h != base {
		t.Fatalf("resolve: %s %v", h, err)
	}
	if _, err := r.ResolveCommitish(ctx, "nope"); err == nil {
		t.Fatal("unknown revisions fail")
	}
}

func TestHistoryOfLines(t *testing.T) {
	r := newRepo(t)
	write(t, r, "old.go", "a\nb\nc\nd\n")
	c1 := hfCommit(t, r, "one")
	sh(t, r.Root, "git", "mv", "old.go", "new.go")
	hfCommit(t, r, "rename")
	write(t, r, "new.go", "a\nB\nc\nd\n")
	c3 := hfCommit(t, r, "three")
	write(t, r, "new.go", "a\nB\nc\nd\nx\n")
	write(t, r, "other.go", "o\n")
	hfCommit(t, r, "unrelated")
	// Two uncommitted lines at the top shift the selection by two.
	write(t, r, "new.go", "top1\ntop2\na\nB\nc\nd\nx\n")

	revs, err := r.HistoryOfLines(ctx, "new.go", 4, 5, 0) // "B", "c"
	if err != nil {
		t.Fatal(err)
	}
	if len(revs) != 2 || revs[0].Hash != c3 || revs[1].Hash != c1 {
		t.Fatalf("revisions: %+v", revs)
	}
	if revs[0].Path != "new.go" || revs[0].OldPath != "" || !strings.Contains(revs[0].Patch, "+B") {
		t.Fatalf("three: %+v", revs[0])
	}
	if revs[1].Path != "old.go" || revs[1].Subject != "one" {
		t.Fatalf("one: %+v", revs[1])
	}
	if _, err := r.HistoryOfLines(ctx, "untracked.go", 1, 1, 0); err == nil {
		t.Fatal("a file without history fails")
	}
}

// A stand-in for ripgrep that prints canned --json output, so the parsing is
// tested even where rg isn't installed.
func TestFindInFilesRipgrepOutput(t *testing.T) {
	r := newRepo(t)
	script := filepath.Join(t.TempDir(), "fake-rg")
	out := `{"type":"begin","data":{"path":{"text":"a.go"}}}
{"type":"match","data":{"path":{"text":"a.go"},"lines":{"text":"// héllo hello\n"},"line_number":3,"absolute_offset":0,"submatches":[{"match":{"text":"hello"},"start":10,"end":15}]}}
{"type":"match","data":{"path":{"bytes":"YmluL3guZ28="},"lines":{"bytes":"aGVsbG8K"},"line_number":1,"absolute_offset":0,"submatches":[{"match":{"text":"hello"},"start":0,"end":5}]}}
{"type":"end","data":{"path":{"text":"a.go"}}}
{"type":"summary","data":{}}
`
	os.WriteFile(filepath.Join(filepath.Dir(script), "out.json"), []byte(out), 0o644)
	os.WriteFile(script, []byte("#!/bin/sh\ncat \""+filepath.Join(filepath.Dir(script), "out.json")+"\"\n"), 0o755)
	res, err := r.findRipgrep(ctx, script, FindOptions{Query: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Engine != "ripgrep" || res.Total != 2 || len(res.Files) != 2 {
		t.Fatalf("result: %+v", res)
	}
	a := res.Files[0].Lines[0]
	if res.Files[0].Path != "a.go" || a.Line != 3 || a.Text != "// héllo hello" || !reflect.DeepEqual(a.Ranges, []FindRange{{9, 14}}) {
		t.Fatalf("a.go: %+v", a)
	}
	if res.Files[1].Path != "bin/x.go" || res.Files[1].Lines[0].Text != "hello" {
		t.Fatalf("bytes form: %+v", res.Files[1])
	}
	res, _ = r.findRipgrep(ctx, script, FindOptions{Query: "hello", MaxResults: 1})
	if res.Total != 1 || !res.Truncated {
		t.Fatalf("limit: %+v", res)
	}
}

func TestPathsChangedSince(t *testing.T) {
	r := newRepo(t)
	write(t, r, "old.txt", "o\n")
	write(t, r, "dir/gone.txt", "g\n")
	write(t, r, "dir/keep.txt", "k\n")
	hfCommit(t, r, "init")
	long := time.Now().Add(-48 * time.Hour)
	for _, p := range []string{"old.txt", "dir/keep.txt", "dir"} {
		os.Chtimes(filepath.Join(r.Root, p), long, long)
	}
	since := time.Now().Add(-time.Hour).UnixMilli()
	write(t, r, "new.txt", "n\n")
	got := r.PathsChangedSince([]string{"old.txt", "new.txt", "dir/keep.txt"}, since)
	if runtime.GOOS == "darwin" && !reflect.DeepEqual(got, []string{"new.txt"}) {
		t.Fatalf("changed = %q, want [new.txt]", got)
	}
	os.Remove(filepath.Join(r.Root, "dir", "gone.txt")) // the folder's time moves
	got = r.PathsChangedSince([]string{"dir/gone.txt"}, since)
	if !reflect.DeepEqual(got, []string{"dir/gone.txt"}) {
		t.Fatalf("deleted = %q, want [dir/gone.txt]", got)
	}
}
