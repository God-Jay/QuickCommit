package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Remote is a configured remote.
type Remote struct {
	Name     string `json:"name"`
	FetchURL string `json:"fetchUrl"`
	PushURL  string `json:"pushUrl"` // same as FetchURL unless set separately
}

// RemoteNames lists the remotes' names.
func (r *Repo) RemoteNames(ctx context.Context) ([]string, error) {
	out, err := r.gitEn(ctx, "remote")
	if err != nil {
		return nil, err
	}
	return strings.Fields(string(out)), nil
}

// Remotes lists the remotes with their URLs.
func (r *Repo) Remotes(ctx context.Context) ([]Remote, error) {
	names, err := r.RemoteNames(ctx)
	if err != nil {
		return nil, err
	}
	list := []Remote{}
	for _, n := range names {
		rm := Remote{Name: n}
		if out, err := r.gitEn(ctx, "remote", "get-url", n); err == nil {
			rm.FetchURL = strings.TrimSpace(string(out))
		}
		if out, err := r.gitEn(ctx, "remote", "get-url", "--push", n); err == nil {
			rm.PushURL = strings.TrimSpace(string(out))
		}
		list = append(list, rm)
	}
	return list, nil
}

func checkRemoteName(ctx context.Context, r *Repo, name string) error {
	if strings.TrimSpace(name) == "" || strings.HasPrefix(name, "-") || strings.ContainsAny(name, " \t\n") {
		return fmt.Errorf("%q is not a valid remote name", name)
	}
	if _, err := r.gitEn(ctx, "check-ref-format", "refs/remotes/"+name+"/x"); err != nil {
		return fmt.Errorf("%q is not a valid remote name", name)
	}
	return nil
}

func checkURL(url string) error {
	if strings.TrimSpace(url) == "" {
		return errors.New("enter a URL")
	}
	if strings.HasPrefix(url, "-") {
		return fmt.Errorf("%q is not a valid URL", url)
	}
	return nil
}

func (r *Repo) hasRemote(ctx context.Context, name string) bool {
	names, _ := r.RemoteNames(ctx)
	for _, n := range names {
		if n == name {
			return true
		}
	}
	return false
}

// AddRemote adds a remote (without fetching it).
func (r *Repo) AddRemote(ctx context.Context, name, url string) error {
	if err := checkRemoteName(ctx, r, name); err != nil {
		return err
	}
	if err := checkURL(url); err != nil {
		return err
	}
	if r.hasRemote(ctx, name) {
		return fmt.Errorf("remote %q already exists", name)
	}
	_, err := r.gitEn(ctx, "remote", "add", "--", name, url)
	return err
}

// RenameRemote renames a remote and its remote-tracking branches.
func (r *Repo) RenameRemote(ctx context.Context, from, to string) error {
	if !r.hasRemote(ctx, from) {
		return fmt.Errorf("remote %q not found", from)
	}
	if err := checkRemoteName(ctx, r, to); err != nil {
		return err
	}
	if r.hasRemote(ctx, to) {
		return fmt.Errorf("remote %q already exists", to)
	}
	_, err := r.gitEn(ctx, "remote", "rename", "--", from, to)
	return err
}

// RemoveRemote removes a remote and its remote-tracking branches.
func (r *Repo) RemoveRemote(ctx context.Context, name string) error {
	if !r.hasRemote(ctx, name) {
		return fmt.Errorf("remote %q not found", name)
	}
	_, err := r.gitEn(ctx, "remote", "remove", "--", name)
	return err
}

// SetRemoteURL changes a remote's URL (the push URL only when push is set).
func (r *Repo) SetRemoteURL(ctx context.Context, name, url string, push bool) error {
	if !r.hasRemote(ctx, name) {
		return fmt.Errorf("remote %q not found", name)
	}
	if err := checkURL(url); err != nil {
		return err
	}
	args := []string{"remote", "set-url"}
	if push {
		args = append(args, "--push")
	}
	_, err := r.gitEn(ctx, append(args, "--", name, url)...)
	return err
}

// Network commands take env (the askpass session) and a progress callback.

// Fetch fetches one remote, or all of them when remote is "".
func (r *Repo) Fetch(ctx context.Context, env []string, progress func(string), remote string, prune bool) error {
	args := []string{"fetch", "--progress"}
	if prune {
		args = append(args, "--prune")
	}
	if remote == "" {
		args = append(args, "--all")
	} else {
		if !r.hasRemote(ctx, remote) {
			return fmt.Errorf("remote %q not found", remote)
		}
		args = append(args, "--", remote)
	}
	_, err := r.GitProgress(ctx, withEnglish(env...), progress, args...)
	return err
}

// PullOptions are the Pull dialog's options.
type PullOptions struct {
	Remote   string `json:"remote"`
	Branch   string `json:"branch"` // branch name on the remote; "" = the upstream
	Rebase   bool   `json:"rebase"`
	FFOnly   bool   `json:"ffOnly"`
	NoCommit bool   `json:"noCommit"`
	Squash   bool   `json:"squash"`
}

// Pull fetches and integrates a remote branch into the current one.
func (r *Repo) Pull(ctx context.Context, env []string, progress func(string), o PullOptions) (*IntegrateResult, error) {
	args := []string{"pull", "--progress", "--no-edit"}
	if o.Rebase {
		args = append(args, "--rebase")
	} else {
		args = append(args, "--no-rebase")
	}
	if o.FFOnly {
		args = append(args, "--ff-only")
	}
	if o.NoCommit {
		args = append(args, "--no-commit")
	}
	if o.Squash {
		args = append(args, "--squash")
	}
	if o.Remote != "" {
		if !r.hasRemote(ctx, o.Remote) {
			return nil, fmt.Errorf("remote %q not found", o.Remote)
		}
		args = append(args, o.Remote)
		if o.Branch != "" {
			if err := checkRev(o.Branch); err != nil {
				return nil, err
			}
			args = append(args, o.Branch)
		}
	}
	out, err := r.GitProgress(ctx, withEnglish(append([]string{"GIT_EDITOR=true"}, env...)...), progress, args...)
	return r.integrateResult(ctx, out, err)
}

// PushOptions describe one push.
type PushOptions struct {
	Remote string `json:"remote"`
	// Source is what to push: a local branch name, or a commit hash to push
	// only up to that commit. "" = the current branch.
	Source string `json:"source"`
	Target string `json:"target"` // branch name on the remote
	// SetUpstream makes the current branch track Remote/Target.
	SetUpstream bool `json:"setUpstream"`
	// Tags: "" = none, "follow" = annotated tags on the pushed commits, "all".
	Tags           string `json:"tags"`
	ForceWithLease bool   `json:"forceWithLease"`
}

// PushResult reports how a push went.
type PushResult struct {
	// Status: "ok", or "rejected" when the remote has commits we don't
	// (non-fast-forward): merge or rebase, then push again.
	Status string `json:"status"`
	Output string `json:"output"`
}

// Push pushes Source to Remote's Target branch.
func (r *Repo) Push(ctx context.Context, env []string, progress func(string), o PushOptions) (*PushResult, error) {
	if !r.hasRemote(ctx, o.Remote) {
		return nil, fmt.Errorf("remote %q not found", o.Remote)
	}
	if err := r.ValidateBranchName(ctx, o.Target); err != nil {
		return nil, err
	}
	src := o.Source
	if src == "" {
		out, err := r.gitEn(ctx, "symbolic-ref", "--quiet", "--short", "HEAD")
		if err != nil {
			return nil, errors.New("HEAD is detached: choose a branch or commit to push")
		}
		src = strings.TrimSpace(string(out))
	}
	if err := checkRev(src); err != nil {
		return nil, err
	}
	srcRef := src
	if r.RefExists(ctx, "refs/heads/"+src) {
		srcRef = "refs/heads/" + src
	} else if _, err := r.ResolveCommit(ctx, src); err != nil {
		return nil, err
	}
	args := []string{"push", "--progress"}
	if o.SetUpstream && strings.HasPrefix(srcRef, "refs/heads/") {
		args = append(args, "--set-upstream")
	}
	if o.ForceWithLease {
		args = append(args, "--force-with-lease")
	}
	switch o.Tags {
	case "follow":
		args = append(args, "--follow-tags")
	case "all":
		args = append(args, "--tags")
	}
	args = append(args, "--", o.Remote, srcRef+":refs/heads/"+o.Target)
	_, err := r.GitProgress(ctx, withEnglish(env...), progress, args...)
	return pushResult(err)
}

func pushResult(err error) (*PushResult, error) {
	if err == nil {
		return &PushResult{Status: "ok"}, nil
	}
	var ge *Error
	if errors.As(err, &ge) && strings.Contains(ge.Output, "[rejected]") &&
		(strings.Contains(ge.Output, "non-fast-forward") || strings.Contains(ge.Output, "fetch first")) {
		return &PushResult{Status: "rejected", Output: strings.TrimSpace(ge.Output)}, nil
	}
	return nil, err
}

// PushRefs pushes or deletes refs on a remote (tags, remote branches):
// `git push [--delete] <remote> <refs…>`.
func (r *Repo) PushRefs(ctx context.Context, env []string, progress func(string), remote string, del bool, refs ...string) error {
	if !r.hasRemote(ctx, remote) {
		return fmt.Errorf("remote %q not found", remote)
	}
	args := []string{"push", "--progress"}
	if del {
		args = append(args, "--delete")
	}
	args = append(args, "--", remote)
	for _, ref := range refs {
		if err := checkRev(ref); err != nil {
			return err
		}
		args = append(args, ref)
	}
	_, err := r.GitProgress(ctx, withEnglish(env...), progress, args...)
	return err
}

// PushTarget is where the Push dialog pushes by default.
type PushTarget struct {
	Branch      string   `json:"branch"` // the branch to push; "" when HEAD is detached
	Current     bool     `json:"current"`
	Remote      string   `json:"remote"`
	Target      string   `json:"target"`      // branch name on the remote
	HasUpstream bool     `json:"hasUpstream"` // false: push with --set-upstream
	Remotes     []string `json:"remotes"`
}

// DefaultPushTarget is where branch ("" = the current one) is pushed by
// default: its upstream, else the branch of the same name on the first
// remote (origin preferred).
func (r *Repo) DefaultPushTarget(ctx context.Context, branch string) (*PushTarget, error) {
	t := &PushTarget{Branch: branch}
	var err error
	if t.Remotes, err = r.RemoteNames(ctx); err != nil {
		return nil, err
	}
	head := ""
	if out, err := r.gitEn(ctx, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		head = strings.TrimSpace(string(out))
	}
	if t.Branch == "" {
		t.Branch = head
	} else if !r.RefExists(ctx, "refs/heads/"+t.Branch) {
		return nil, fmt.Errorf("branch %q not found", t.Branch)
	}
	t.Current = t.Branch != "" && t.Branch == head
	if t.Branch != "" {
		remote, _ := r.gitEn(ctx, "config", "--get", "branch."+t.Branch+".remote")
		merge, _ := r.gitEn(ctx, "config", "--get", "branch."+t.Branch+".merge")
		rm, mg := strings.TrimSpace(string(remote)), strings.TrimSpace(string(merge))
		if rm != "" && rm != "." && mg != "" && r.hasRemote(ctx, rm) {
			t.Remote, t.Target, t.HasUpstream = rm, strings.TrimPrefix(mg, "refs/heads/"), true
			return t, nil
		}
		t.Target = t.Branch
	}
	for _, n := range t.Remotes {
		if n == "origin" {
			t.Remote = n
		}
	}
	if t.Remote == "" && len(t.Remotes) > 0 {
		t.Remote = t.Remotes[0]
	}
	return t, nil
}

// OutgoingCommits lists what pushing source to remote/target would send:
// commits not on remote/target when that branch exists, else commits not
// on any remote.
func (r *Repo) OutgoingCommits(ctx context.Context, source, remote, target string, limit int) ([]CommitInfo, error) {
	if source == "" {
		source = "HEAD"
	}
	if err := checkRev(source); err != nil {
		return nil, err
	}
	if !r.HasHead(ctx) {
		return []CommitInfo{}, nil
	}
	if limit <= 0 {
		limit = 1000
	}
	args := []string{"log", "--topo-order", "--decorate=full", "--format=" + logFormat, "-n", strconv.Itoa(limit), source, "--not"}
	if remote != "" && target != "" && r.RefExists(ctx, "refs/remotes/"+remote+"/"+target) {
		args = append(args, "refs/remotes/"+remote+"/"+target)
	} else {
		args = append(args, "--remotes")
	}
	out, err := r.gitEn(ctx, append(args, "--")...)
	if err != nil {
		return nil, err
	}
	return parseLog(string(out)), nil
}

// OutgoingChanges is what pushing source to remote/target changes, all
// commits together: the files that differ between From and source.
type OutgoingChanges struct {
	From    string   `json:"from"` // "" when there is nothing to push
	Changes []Change `json:"changes"`
}

// OutgoingChanges diffs source against where its outgoing commits start:
// the merge base with remote/target when that branch exists, else the
// parent of the oldest commit not on any remote (the empty tree when that
// commit is a root).
func (r *Repo) OutgoingChanges(ctx context.Context, source, remote, target string) (*OutgoingChanges, error) {
	if source == "" {
		source = "HEAD"
	}
	if err := checkRev(source); err != nil {
		return nil, err
	}
	res := &OutgoingChanges{Changes: []Change{}}
	if !r.HasHead(ctx) {
		return res, nil
	}
	from, err := r.outgoingBase(ctx, source, remote, target)
	if err != nil || from == "" {
		return res, err
	}
	changes, err := r.RangeChanges(ctx, from, source)
	if err != nil {
		return nil, err
	}
	res.From, res.Changes = from, changes
	return res, nil
}

func (r *Repo) outgoingBase(ctx context.Context, source, remote, target string) (string, error) {
	ref := "refs/remotes/" + remote + "/" + target
	exclude := "--remotes"
	if remote != "" && target != "" && r.RefExists(ctx, ref) {
		if out, err := r.gitEn(ctx, "merge-base", source, ref); err == nil {
			base := strings.TrimSpace(string(out))
			if head, _ := r.ResolveCommit(ctx, source); base == head {
				return "", nil // source is already on remote/target
			}
			return base, nil
		}
		exclude = ref // unrelated histories: start from the oldest outgoing commit
	}
	out, err := r.gitEn(ctx, "rev-list", "--topo-order", "--reverse", "--parents", source, "--not", exclude, "--")
	if err != nil {
		return "", err
	}
	first, _, _ := strings.Cut(string(out), "\n")
	f := strings.Fields(first)
	switch {
	case len(f) == 0:
		return "", nil
	case len(f) == 1:
		return r.emptyTreeID(ctx)
	}
	return f[1], nil
}

// UpdateOptions is how Update Project integrates the upstream.
type UpdateOptions struct {
	Rebase bool `json:"rebase"` // else merge
}

// UpdateResult summarizes Update Project.
type UpdateResult struct {
	// Status: "ok", "upToDate", "noUpstream", "conflicts" (mid-merge or
	// mid-rebase; the stash, if any, is kept) or "stashConflicts" (updated,
	// but restoring the local changes conflicted; the stash is kept).
	Status   string   `json:"status"`
	Upstream string   `json:"upstream"`
	Old      string   `json:"old"`
	New      string   `json:"new"`
	Commits  int      `json:"commits"` // commits received (old..new)
	Files    []Change `json:"files"`   // files changed old → new
	Stash    string   `json:"stash"`   // kept stash commit, when not restored
	Output   string   `json:"output"`
}

// Update is Update Project for the current branch: fetch its upstream's
// remote, stash local changes, merge or rebase onto the upstream, restore
// the changes, and summarize what came in.
func (r *Repo) Update(ctx context.Context, env []string, progress func(string), o UpdateOptions) (*UpdateResult, error) {
	branchOut, err := r.gitEn(ctx, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return nil, errors.New("HEAD is detached: check out a branch to update it")
	}
	if st := r.State(); st != StateClean {
		return nil, fmt.Errorf("the repository is in the middle of an operation (%s); finish or abort it first", st)
	}
	branch := strings.TrimSpace(string(branchOut))
	res := &UpdateResult{Files: []Change{}}
	remoteOut, _ := r.gitEn(ctx, "config", "--get", "branch."+branch+".remote")
	remote := strings.TrimSpace(string(remoteOut))
	upOut, err := r.gitEn(ctx, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
	if err != nil || remote == "" {
		// Still fetch, so remote branches are current.
		if ferr := r.Fetch(ctx, env, progress, "", true); ferr != nil {
			return nil, ferr
		}
		res.Status = "noUpstream"
		return res, nil
	}
	res.Upstream = strings.TrimSpace(string(upOut))
	if remote != "." {
		if err := r.Fetch(ctx, env, progress, remote, true); err != nil {
			return nil, err
		}
	}
	if !r.RefExists(ctx, "refs/remotes/"+res.Upstream) && !r.RefExists(ctx, "refs/heads/"+res.Upstream) {
		return nil, fmt.Errorf("the upstream %s no longer exists", res.Upstream)
	}
	if res.Old, err = r.ResolveCommit(ctx, "HEAD"); err != nil {
		return nil, err
	}
	behind, err := r.gitEn(ctx, "rev-list", "--count", "HEAD..@{upstream}")
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(string(behind)) == "0" {
		res.Status, res.New = "upToDate", res.Old
		return res, nil
	}

	if progress != nil {
		progress("Saving local changes…")
	}
	stash, err := r.stashForOperation(ctx, "QuickCommit: update project", false)
	if err != nil {
		return nil, err
	}
	var ir *IntegrateResult
	if o.Rebase {
		ir, err = r.Rebase(ctx, RebaseOptions{Onto: "@{upstream}"})
	} else {
		ir, err = r.Merge(ctx, MergeOptions{Branch: "@{upstream}"})
	}
	if err != nil || ir.Status == "localChanges" {
		if stash != "" {
			r.popStash(ctx, stash)
		}
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("files in the way of the update:\n%s", strings.Join(ir.Files, "\n"))
	}
	res.Output = ir.Output
	if ir.Status == "conflicts" {
		res.Status, res.Stash = "conflicts", stash
		return res, nil
	}
	res.Status = "ok"
	if stash != "" {
		if progress != nil {
			progress("Restoring local changes…")
		}
		conflicts, err := r.popStash(ctx, stash)
		if conflicts {
			res.Status, res.Stash = "stashConflicts", stash
		} else if err != nil {
			res.Status, res.Stash = "stashConflicts", stash
			res.Output = strings.TrimSpace(res.Output + "\n" + err.Error())
		}
	}
	if res.New, err = r.ResolveCommit(ctx, "HEAD"); err != nil {
		return nil, err
	}
	if count, err := r.gitEn(ctx, "rev-list", "--count", res.Old+".."+res.New); err == nil {
		res.Commits, _ = strconv.Atoi(strings.TrimSpace(string(count)))
	}
	if files, err := r.RangeChanges(ctx, res.Old, res.New); err == nil {
		res.Files = files
	}
	return res, nil
}

// Clone clones url into parent/name and returns the new working tree.
func Clone(ctx context.Context, env []string, progress func(string), url, parent, name string) (string, error) {
	if err := checkURL(url); err != nil {
		return "", err
	}
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) || strings.HasPrefix(name, "-") {
		return "", fmt.Errorf("%q is not a valid folder name", name)
	}
	if st, err := os.Stat(parent); err != nil || !st.IsDir() {
		return "", fmt.Errorf("folder %s not found", parent)
	}
	dest := filepath.Join(parent, name)
	entries, err := os.ReadDir(dest)
	if err == nil && len(entries) > 0 {
		return "", fmt.Errorf("%s already exists and is not empty", dest)
	}
	existed := err == nil
	if _, err := RunIn(ctx, parent, withEnglish(env...), progress, "clone", "--progress", "--", url, name); err != nil {
		// A cancelled clone can leave a partial folder behind.
		if !existed {
			os.RemoveAll(dest)
		}
		return "", err
	}
	return dest, nil
}

// CloneName guesses the folder name for a clone URL, like git does.
func CloneName(url string) string {
	u := strings.TrimRight(strings.TrimSpace(url), "/")
	u = strings.TrimSuffix(u, "/.git")
	if i := strings.LastIndexAny(u, "/:"); i >= 0 {
		u = u[i+1:]
	}
	u = strings.TrimSuffix(u, ".git")
	if u == "" {
		return "repository"
	}
	return u
}

// TagOptions create a tag.
type TagOptions struct {
	Name    string `json:"name"`
	Commit  string `json:"commit"`  // "" = HEAD
	Message string `json:"message"` // non-empty makes an annotated tag
	Force   bool   `json:"force"`   // replace an existing tag
}

// CreateTag creates a lightweight or annotated tag.
func (r *Repo) CreateTag(ctx context.Context, o TagOptions) error {
	if err := r.ValidateTagName(ctx, o.Name); err != nil {
		return err
	}
	commit := o.Commit
	if commit == "" {
		commit = "HEAD"
	}
	if _, err := r.ResolveCommit(ctx, commit); err != nil {
		return err
	}
	if !o.Force && r.RefExists(ctx, "refs/tags/"+o.Name) {
		return fmt.Errorf("tag %q already exists", o.Name)
	}
	args := []string{"tag"}
	if o.Force {
		args = append(args, "-f")
	}
	var stdin []byte
	if strings.TrimSpace(o.Message) != "" {
		args = append(args, "-a", "-F", "-")
		stdin = []byte(o.Message)
	}
	_, err := r.GitWith(ctx, englishEnv, stdin, append(args, o.Name, commit)...)
	return err
}

// DeleteTag deletes a local tag.
func (r *Repo) DeleteTag(ctx context.Context, name string) error {
	if err := checkRev(name); err != nil {
		return err
	}
	if !r.RefExists(ctx, "refs/tags/"+name) {
		return fmt.Errorf("tag %q not found", name)
	}
	_, err := r.gitEn(ctx, "tag", "-d", name)
	return err
}
