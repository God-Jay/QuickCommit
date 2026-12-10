package git

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// remoteSetup makes a bare "origin" with one commit and two clones of it.
func remoteSetup(t *testing.T) (bare string, a, b *Repo) {
	t.Helper()
	bare = filepath.Join(t.TempDir(), "origin.git")
	sh(t, filepath.Dir(bare), "git", "init", "-q", "--bare", "-b", "main", bare)
	seed := newRepo(t)
	commitFile(t, seed, "a.txt", "1\n2\n3\n4\n5\n6\n", "initial")
	sh(t, seed.Root, "git", "push", "-q", bare, "main")
	clone := func() *Repo {
		dir := t.TempDir()
		sh(t, dir, "git", "clone", "-q", bare, ".")
		sh(t, dir, "git", "config", "user.name", "Test")
		sh(t, dir, "git", "config", "user.email", "test@example.com")
		r, err := Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	return bare, clone(), clone()
}

func rev(t *testing.T, r *Repo, name string) string {
	t.Helper()
	return strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", name))
}

func TestRemotesCRUD(t *testing.T) {
	bare, a, _ := remoteSetup(t)
	if err := a.AddRemote(ctx, "upstream", "https://example.com/x.git"); err != nil {
		t.Fatal(err)
	}
	if err := a.AddRemote(ctx, "upstream", "x"); err == nil {
		t.Fatal("duplicate remote")
	}
	if err := a.AddRemote(ctx, "-bad", "x"); err == nil {
		t.Fatal("option-like remote name")
	}
	if err := a.SetRemoteURL(ctx, "upstream", "https://example.com/y.git", false); err != nil {
		t.Fatal(err)
	}
	if err := a.SetRemoteURL(ctx, "upstream", "https://example.com/push.git", true); err != nil {
		t.Fatal(err)
	}
	if err := a.RenameRemote(ctx, "upstream", "fork"); err != nil {
		t.Fatal(err)
	}
	list, err := a.Remotes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := []Remote{
		{Name: "fork", FetchURL: "https://example.com/y.git", PushURL: "https://example.com/push.git"},
		{Name: "origin", FetchURL: bare, PushURL: bare},
	}
	if !reflect.DeepEqual(list, want) {
		t.Fatalf("remotes = %+v", list)
	}
	if err := a.RemoveRemote(ctx, "fork"); err != nil {
		t.Fatal(err)
	}
	if names, _ := a.RemoteNames(ctx); !reflect.DeepEqual(names, []string{"origin"}) {
		t.Fatalf("names = %v", names)
	}
}

func TestFetchPullAndOutgoing(t *testing.T) {
	_, a, b := remoteSetup(t)
	commitFile(t, b, "b.txt", "b\n", "from b")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	sh(t, b.Root, "git", "push", "-q", "origin", "main:gone-soon")
	sh(t, a.Root, "git", "fetch", "-q")
	sh(t, b.Root, "git", "push", "-q", "origin", "--delete", "gone-soon")

	var lines []string
	if err := a.Fetch(ctx, nil, func(l string) { lines = append(lines, l) }, "", true); err != nil {
		t.Fatal(err)
	}
	if rev(t, a, "origin/main") != rev(t, b, "HEAD") {
		t.Fatal("fetch did not update origin/main")
	}
	if a.RefExists(ctx, "refs/remotes/origin/gone-soon") {
		t.Fatal("prune did not remove a deleted remote branch")
	}
	if err := a.Fetch(ctx, nil, nil, "nope", false); err == nil {
		t.Fatal("unknown remote")
	}

	// Pull with ff-only works when a has nothing of its own.
	res, err := a.Pull(ctx, nil, nil, PullOptions{Remote: "origin", Branch: "main", FFOnly: true})
	if err != nil || res.Status != "ok" || rev(t, a, "HEAD") != rev(t, b, "HEAD") {
		t.Fatal(res, err)
	}

	// Diverged: ff-only fails, rebase puts a's commit on top.
	commitFile(t, a, "c.txt", "c\n", "from a")
	commitFile(t, b, "d.txt", "d\n", "from b again")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	if _, err := a.Pull(ctx, nil, nil, PullOptions{Remote: "origin", Branch: "main", FFOnly: true}); err == nil {
		t.Fatal("ff-only pull of diverged branches")
	}
	res, err = a.Pull(ctx, nil, nil, PullOptions{Remote: "origin", Branch: "main", Rebase: true})
	if err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	if parents := strings.Fields(sh(t, a.Root, "git", "log", "-1", "--format=%P")); len(parents) != 1 || parents[0] != rev(t, b, "HEAD") {
		t.Fatal("rebase pull did not linearize")
	}

	out, err := a.OutgoingCommits(ctx, "", "origin", "main", 0)
	if err != nil || len(out) != 1 || out[0].Subject != "from a" {
		t.Fatalf("outgoing = %+v, %v", out, err)
	}
	// No remote branch of that name: everything not on any remote.
	sh(t, a.Root, "git", "switch", "-q", "-c", "topic")
	commitFile(t, a, "e.txt", "e\n", "topic work")
	out, err = a.OutgoingCommits(ctx, "", "origin", "topic", 0)
	if err != nil || len(out) != 2 {
		t.Fatalf("outgoing without remote branch = %+v, %v", out, err)
	}
	paths := func(oc *OutgoingChanges) []string {
		var p []string
		for _, c := range oc.Changes {
			p = append(p, c.Path)
		}
		return p
	}
	// All outgoing commits together, from the commit before the oldest one.
	oc, err := a.OutgoingChanges(ctx, "", "origin", "topic")
	if err != nil || oc.From != rev(t, a, "origin/main") || !reflect.DeepEqual(paths(oc), []string{"c.txt", "e.txt"}) {
		t.Fatalf("outgoing changes without remote branch = %+v, %v", oc, err)
	}
	// From the merge base when the remote branch exists.
	oc, err = a.OutgoingChanges(ctx, "", "origin", "main")
	if err != nil || oc.From != rev(t, a, "origin/main") || !reflect.DeepEqual(paths(oc), []string{"c.txt", "e.txt"}) {
		t.Fatalf("outgoing changes = %+v, %v", oc, err)
	}
	if oc, err = a.OutgoingChanges(ctx, "origin/main", "origin", "main"); err != nil || oc.From != "" || len(oc.Changes) != 0 {
		t.Fatalf("nothing to push = %+v, %v", oc, err)
	}

	// Merge pull with a conflict leaves the repository mid-merge.
	sh(t, a.Root, "git", "switch", "-q", "main")
	commitFile(t, a, "a.txt", "1 a\n2\n3\n4\n5\n6\n", "a edits line 1")
	commitFile(t, b, "a.txt", "1 b\n2\n3\n4\n5\n6\n", "b edits line 1")
	sh(t, b.Root, "git", "pull", "-q", "--rebase", "origin", "main")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	res, err = a.Pull(ctx, nil, nil, PullOptions{Remote: "origin", Branch: "main"})
	if err != nil || res.Status != "conflicts" || a.State() != StateMerging {
		t.Fatal(res, err)
	}
}

func TestOutgoingChangesFromRoot(t *testing.T) {
	r := newRepo(t)
	commitFile(t, r, "a.txt", "a\n", "first")
	commitFile(t, r, "b.txt", "b\n", "second")
	oc, err := r.OutgoingChanges(ctx, "", "origin", "main")
	if err != nil || len(oc.Changes) != 2 || oc.Changes[0].Status != StatusAdded || oc.Changes[1].Status != StatusAdded {
		t.Fatalf("first push = %+v, %v", oc, err)
	}
}

func TestPush(t *testing.T) {
	bare, a, b := remoteSetup(t)
	tgt, err := a.DefaultPushTarget(ctx, "")
	if err != nil || tgt.Remote != "origin" || tgt.Target != "main" || !tgt.HasUpstream || tgt.Branch != "main" {
		t.Fatalf("default target = %+v, %v", tgt, err)
	}

	// A new branch without upstream: pushed with --set-upstream.
	sh(t, a.Root, "git", "switch", "-q", "-c", "feat")
	commitFile(t, a, "f.txt", "f\n", "feat")
	tgt, _ = a.DefaultPushTarget(ctx, "")
	if tgt.HasUpstream || tgt.Target != "feat" || tgt.Remote != "origin" || !tgt.Current {
		t.Fatalf("target for new branch = %+v", tgt)
	}
	if other, err := a.DefaultPushTarget(ctx, "main"); err != nil || other.Current || !other.HasUpstream || other.Target != "main" {
		t.Fatalf("target for another branch = %+v, %v", other, err)
	}
	if _, err := a.DefaultPushTarget(ctx, "nope"); err == nil {
		t.Fatal("unknown branch accepted")
	}
	res, err := a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Target: "feat", SetUpstream: true})
	if err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	if up := strings.TrimSpace(sh(t, a.Root, "git", "rev-parse", "--abbrev-ref", "feat@{upstream}")); up != "origin/feat" {
		t.Fatalf("upstream = %q", up)
	}
	if rev(t, a, "feat") != strings.TrimSpace(sh(t, bare, "git", "rev-parse", "feat")) {
		t.Fatal("feat not on the remote")
	}

	// Push only up to a commit.
	commitFile(t, a, "g.txt", "1\n", "g1")
	upTo := rev(t, a, "HEAD")
	commitFile(t, a, "g.txt", "2\n", "g2")
	if res, err := a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Source: upTo, Target: "feat"}); err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	if got := strings.TrimSpace(sh(t, bare, "git", "rev-parse", "feat")); got != upTo {
		t.Fatalf("remote feat = %s, want %s", got, upTo)
	}

	// Rejected when the remote moved on.
	commitFile(t, b, "b.txt", "b\n", "b")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	sh(t, a.Root, "git", "switch", "-q", "main")
	commitFile(t, a, "a2.txt", "a\n", "a")
	res, err = a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Target: "main"})
	if err != nil || res.Status != "rejected" {
		t.Fatalf("push over newer remote: %+v, %v", res, err)
	}
	// force-with-lease refuses: our origin/main is stale.
	if _, err := a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Target: "main", ForceWithLease: true}); err == nil {
		t.Fatal("force-with-lease with a stale remote-tracking branch succeeded")
	}
	// After fetching, force-with-lease overwrites.
	sh(t, a.Root, "git", "fetch", "-q")
	if res, err := a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Target: "main", ForceWithLease: true}); err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}

	// Tags, and deleting remote refs.
	sh(t, a.Root, "git", "tag", "-a", "-m", "v1", "v1")
	sh(t, a.Root, "git", "tag", "light")
	commitFile(t, a, "h.txt", "h\n", "h")
	if res, err := a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Target: "main", Tags: "follow"}); err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	tags := sh(t, bare, "git", "tag")
	if !strings.Contains(tags, "v1") || strings.Contains(tags, "light") {
		t.Fatalf("--follow-tags pushed %q", tags)
	}
	if err := a.PushRefs(ctx, nil, nil, "origin", false, "refs/tags/light"); err != nil {
		t.Fatal(err)
	}
	if err := a.PushRefs(ctx, nil, nil, "origin", true, "refs/tags/v1", "feat"); err != nil {
		t.Fatal(err)
	}
	if tags := sh(t, bare, "git", "tag"); strings.TrimSpace(tags) != "light" {
		t.Fatalf("remote tags = %q", tags)
	}
	if _, err := a.Git(ctx, "--git-dir="+bare, "rev-parse", "--verify", "-q", "refs/heads/feat"); err == nil {
		t.Fatal("remote branch not deleted")
	}

	if _, err := a.Push(ctx, nil, nil, PushOptions{Remote: "nope", Target: "main"}); err == nil {
		t.Fatal("unknown remote")
	}
	if _, err := a.Push(ctx, nil, nil, PushOptions{Remote: "origin", Target: "bad name"}); err == nil {
		t.Fatal("invalid target")
	}
}

func TestUpdate(t *testing.T) {
	_, a, b := remoteSetup(t)
	res, err := a.Update(ctx, nil, nil, UpdateOptions{})
	if err != nil || res.Status != "upToDate" {
		t.Fatal(res, err)
	}

	// Merge: local uncommitted edit at the other end of a.txt survives.
	commitFile(t, b, "a.txt", "1 b\n2\n3\n4\n5\n6\n", "b edits line 1")
	commitFile(t, b, "new.txt", "n\n", "b adds new")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	commitFile(t, a, "mine.txt", "m\n", "a commits")
	write(t, a, "a.txt", "1\n2\n3\n4\n5\n6 local\n")
	old := rev(t, a, "HEAD")
	res, err = a.Update(ctx, nil, nil, UpdateOptions{})
	if err != nil || res.Status != "ok" || res.Old != old || res.Upstream != "origin/main" {
		t.Fatal(res, err)
	}
	if res.Commits != 3 { // b's two commits and the merge
		t.Fatalf("commits = %d", res.Commits)
	}
	paths := []string{}
	for _, f := range res.Files {
		paths = append(paths, f.Path)
	}
	if !reflect.DeepEqual(paths, []string{"a.txt", "new.txt"}) {
		t.Fatalf("files = %v", paths)
	}
	if got := readFile(t, a, "a.txt"); got != "1 b\n2\n3\n4\n5\n6 local\n" {
		t.Fatalf("a.txt = %q", got)
	}
	if stashCount(t, a) != 0 {
		t.Fatal("stash left behind")
	}

	// Rebase mode keeps history linear.
	sh(t, a.Root, "git", "checkout", "-q", "--", "a.txt")
	sh(t, a.Root, "git", "push", "-q", "origin", "main")
	sh(t, b.Root, "git", "pull", "-q", "--no-rebase", "origin", "main")
	commitFile(t, b, "b2.txt", "x\n", "b again")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	commitFile(t, a, "a3.txt", "x\n", "a again")
	res, err = a.Update(ctx, nil, nil, UpdateOptions{Rebase: true})
	if err != nil || res.Status != "ok" {
		t.Fatal(res, err)
	}
	if parents := strings.Fields(sh(t, a.Root, "git", "log", "-1", "--format=%P")); len(parents) != 1 || parents[0] != rev(t, b, "HEAD") {
		t.Fatal("rebase update did not linearize")
	}

	// A local change that conflicts with incoming work: updated, stash kept.
	sh(t, a.Root, "git", "push", "-q", "-f", "origin", "main")
	sh(t, b.Root, "git", "fetch", "-q")
	sh(t, b.Root, "git", "reset", "-q", "--hard", "origin/main")
	commitFile(t, b, "a.txt", "1 b2\n2\n3\n4\n5\n6\n", "b edits line 1 again")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	write(t, a, "a.txt", "1 local\n2\n3\n4\n5\n6\n")
	res, err = a.Update(ctx, nil, nil, UpdateOptions{})
	if err != nil || res.Status != "stashConflicts" || res.Stash == "" || stashCount(t, a) != 1 {
		t.Fatal(res, err)
	}
	sh(t, a.Root, "git", "reset", "-q", "--hard")

	// Merge conflicts in the update itself.
	commitFile(t, a, "a.txt", "1 mine\n2\n3\n4\n5\n6\n", "a edits line 1")
	commitFile(t, b, "a.txt", "1 theirs\n2\n3\n4\n5\n6\n", "b edits line 1 once more")
	sh(t, b.Root, "git", "push", "-q", "origin", "main")
	res, err = a.Update(ctx, nil, nil, UpdateOptions{})
	if err != nil || res.Status != "conflicts" || a.State() != StateMerging {
		t.Fatal(res, err)
	}
	if _, err := a.Update(ctx, nil, nil, UpdateOptions{}); err == nil {
		t.Fatal("update while merging")
	}
	sh(t, a.Root, "git", "merge", "--abort")

	// No upstream.
	sh(t, a.Root, "git", "switch", "-q", "-c", "lonely")
	if res, err := a.Update(ctx, nil, nil, UpdateOptions{}); err != nil || res.Status != "noUpstream" {
		t.Fatal(res, err)
	}
}

func TestClone(t *testing.T) {
	bare, _, _ := remoteSetup(t)
	parent := t.TempDir()
	if name := CloneName(bare); name != "origin" {
		t.Fatalf("CloneName = %q", name)
	}
	for url, want := range map[string]string{
		"https://github.com/user/repo.git": "repo",
		"git@github.com:user/repo.git":     "repo",
		"https://example.com/a/b/":         "b",
		"/srv/x/.git":                      "x",
	} {
		if got := CloneName(url); got != want {
			t.Errorf("CloneName(%q) = %q, want %q", url, got, want)
		}
	}
	var lines []string
	dest, err := Clone(ctx, nil, func(l string) { lines = append(lines, l) }, bare, parent, "copy")
	if err != nil {
		t.Fatal(err)
	}
	r, err := Open(ctx, dest)
	if err != nil || filepath.Base(r.Root) != "copy" {
		t.Fatal(r, err)
	}
	if _, err := Clone(ctx, nil, nil, bare, parent, "copy"); err == nil {
		t.Fatal("cloned into a non-empty folder")
	}
	if _, err := Clone(ctx, nil, nil, bare, parent, "../escape"); err == nil {
		t.Fatal("folder name with a path accepted")
	}
	if _, err := Clone(ctx, nil, nil, "--upload-pack=x", parent, "y"); err == nil {
		t.Fatal("option-like URL accepted")
	}
}
