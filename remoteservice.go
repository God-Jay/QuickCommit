package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/askpass"
	"quickcommit/internal/git"
)

// Events for credential prompts: git asks (through the askpass helper),
// the frontend shows a dialog and answers with RemoteService.AnswerPrompt.
const (
	EventAuthPrompt     = "askpass:prompt"
	EventAuthPromptDone = "askpass:done"
)

// AuthPrompt is one question from git or ssh. It never carries an answer.
type AuthPrompt struct {
	ID     int64  `json:"id"`
	Root   string `json:"root"`   // "" for clone
	Window string `json:"window"` // name of the window that started the operation; "" = the main window
	Prompt string `json:"prompt"`
	Secret bool   `json:"secret"` // password or passphrase: mask the input
}

// AuthPromptDone closes a prompt (answered, cancelled or timed out) in every window.
type AuthPromptDone struct {
	ID int64 `json:"id"`
}

func init() {
	application.RegisterEvent[AuthPrompt](EventAuthPrompt)
	application.RegisterEvent[AuthPromptDone](EventAuthPromptDone)
}

type authAnswer struct {
	answer string
	ok     bool
}

type authPrompts struct {
	mu      sync.Mutex
	next    int64
	pending map[int64]chan authAnswer
}

var prompts = &authPrompts{pending: map[int64]chan authAnswer{}}

// ask shows a prompt in the UI and waits for the answer.
func (p *authPrompts) ask(ctx context.Context, root, window, prompt string) (string, bool) {
	p.mu.Lock()
	p.next++
	id := p.next
	ch := make(chan authAnswer, 1)
	p.pending[id] = ch
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		delete(p.pending, id)
		p.mu.Unlock()
		emit(EventAuthPromptDone, AuthPromptDone{ID: id})
	}()
	emit(EventAuthPrompt, AuthPrompt{ID: id, Root: root, Window: window, Prompt: strings.TrimSpace(prompt), Secret: askpass.IsSecret(prompt)})
	select {
	case a := <-ch:
		return a.answer, a.ok
	case <-ctx.Done():
		return "", false
	case <-time.After(10 * time.Minute):
		return "", false
	}
}

func (p *authPrompts) answer(id int64, a authAnswer) {
	p.mu.Lock()
	ch := p.pending[id]
	p.mu.Unlock()
	if ch != nil {
		select {
		case ch <- a:
		default:
		}
	}
}

// windowName is the window a binding call came from.
func windowName(ctx context.Context) string {
	if w, ok := ctx.Value(application.WindowKey).(application.Window); ok && w != nil {
		return w.Name()
	}
	return ""
}

// withAuth runs fn with an askpass session, so git can ask for credentials
// in the UI. The session lives exactly as long as fn.
func withAuth(ctx context.Context, root, window string, fn func(env []string) error) error {
	exe, err := os.Executable()
	if err != nil {
		exe = ""
	}
	sess, err := askpass.Start(ctx, exe, func(pctx context.Context, prompt string) (string, bool) {
		return prompts.ask(pctx, root, window, prompt)
	})
	if err != nil {
		// No prompts possible; credential helpers and ssh-agent still work.
		return fn(nil)
	}
	defer sess.Close()
	return fn(sess.Env())
}

// RemoteService is fetch, pull, push, Update Project, remotes and clone (M2.4, M2.5).
type RemoteService struct{ core *Core }

func (s *RemoteService) changed(r *git.Repo) { emit(EventRepoChanged, RepoEvent{Root: r.Root}) }

// network runs a network operation on a repository with progress, cancel
// and credential prompts.
func (s *RemoteService) network(ctx context.Context, root, title string, fn func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	window := windowName(ctx)
	return RunOp(ctx, r.Root, title, func(ctx context.Context, progress func(string)) error {
		return withAuth(ctx, r.Root, window, func(env []string) error {
			return fn(ctx, r, env, progress)
		})
	})
}

// AnswerPrompt answers a credential prompt; ok=false cancels it.
func (s *RemoteService) AnswerPrompt(id int64, answer string, ok bool) {
	prompts.answer(id, authAnswer{answer: answer, ok: ok})
}

// Remotes lists the configured remotes.
func (s *RemoteService) Remotes(ctx context.Context, root string) ([]git.Remote, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.Remotes(ctx)
}

// AddRemote adds a remote.
func (s *RemoteService) AddRemote(ctx context.Context, root, name, url string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.AddRemote(ctx, name, url)
}

// RenameRemote renames a remote.
func (s *RemoteService) RenameRemote(ctx context.Context, root, from, to string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.RenameRemote(ctx, from, to)
}

// RemoveRemote removes a remote and its remote-tracking branches.
func (s *RemoteService) RemoveRemote(ctx context.Context, root, name string) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.RemoveRemote(ctx, name)
}

// SetRemoteURL changes a remote's fetch URL (or only its push URL).
func (s *RemoteService) SetRemoteURL(ctx context.Context, root, name, url string, push bool) error {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	defer s.changed(r)
	return r.SetRemoteURL(ctx, name, url, push)
}

// Fetch fetches one remote, or all of them when remote is "", pruning
// deleted remote branches.
func (s *RemoteService) Fetch(ctx context.Context, root, remote string) error {
	title := "Fetching"
	if remote != "" {
		title = "Fetching " + remote
	}
	return s.network(ctx, root, title, func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		return r.Fetch(ctx, env, progress, remote, true)
	})
}

// Pull fetches and merges or rebases a remote branch into the current one.
func (s *RemoteService) Pull(ctx context.Context, root string, opts git.PullOptions) (*git.IntegrateResult, error) {
	var res *git.IntegrateResult
	err := s.network(ctx, root, "Pulling", func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		var err error
		res, err = r.Pull(ctx, env, progress, opts)
		return err
	})
	return res, err
}

// Update is Update Project (⌘T) for the current branch. rebase picks
// rebase over merge for this run; the frontend passes the setting by default.
func (s *RemoteService) Update(ctx context.Context, root string, opts git.UpdateOptions) (*git.UpdateResult, error) {
	var res *git.UpdateResult
	err := s.network(ctx, root, "Updating project", func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		var err error
		res, err = r.Update(ctx, env, progress, opts)
		return err
	})
	return res, err
}

// PushInfo is the Push dialog's starting point: the current branch and
// its default target. branch "" means the current branch.
func (s *RemoteService) PushInfo(ctx context.Context, root, branch string) (*git.PushTarget, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.DefaultPushTarget(ctx, branch)
}

// Outgoing lists the commits pushing source ("" = HEAD) to remote/target would send.
func (s *RemoteService) Outgoing(ctx context.Context, root, source, remote, target string) ([]git.CommitInfo, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.OutgoingCommits(ctx, source, remote, target, 1000)
}

// OutgoingChanges lists the files pushing source ("" = HEAD) to
// remote/target would change, all outgoing commits together.
func (s *RemoteService) OutgoingChanges(ctx context.Context, root, source, remote, target string) (*git.OutgoingChanges, error) {
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.OutgoingChanges(ctx, source, remote, target)
}

// Push pushes to a remote branch. Force push (always --force-with-lease)
// is refused for protected branches.
func (s *RemoteService) Push(ctx context.Context, root string, opts git.PushOptions) (*git.PushResult, error) {
	if opts.ForceWithLease && s.core.settings.Get().IsProtected(opts.Target) {
		return nil, fmt.Errorf("force push to %s is not allowed: it is a protected branch (see Settings)", opts.Target)
	}
	var res *git.PushResult
	err := s.network(ctx, root, "Pushing to "+opts.Remote+"/"+opts.Target, func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		var err error
		res, err = r.Push(ctx, env, progress, opts)
		return err
	})
	return res, err
}

// PushTag pushes one tag ("" = all tags) to a remote.
func (s *RemoteService) PushTag(ctx context.Context, root, remote, tag string) error {
	ref := "refs/tags/" + tag
	title := "Pushing tag " + tag
	if tag == "" {
		ref, title = "refs/tags/*:refs/tags/*", "Pushing tags"
	}
	return s.network(ctx, root, title, func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		return r.PushRefs(ctx, env, progress, remote, false, ref)
	})
}

// DeleteRemoteTag deletes a tag on a remote.
func (s *RemoteService) DeleteRemoteTag(ctx context.Context, root, remote, tag string) error {
	if tag == "" {
		return errors.New("no tag given")
	}
	return s.network(ctx, root, "Deleting tag "+tag+" on "+remote, func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		return r.PushRefs(ctx, env, progress, remote, true, "refs/tags/"+tag)
	})
}

// DeleteRemoteBranch deletes a branch on a remote (`git push <remote> --delete <branch>`).
func (s *RemoteService) DeleteRemoteBranch(ctx context.Context, root, remote, branch string) error {
	if branch == "" {
		return errors.New("no branch given")
	}
	return s.network(ctx, root, "Deleting "+remote+"/"+branch, func(ctx context.Context, r *git.Repo, env []string, progress func(string)) error {
		if err := r.PushRefs(ctx, env, progress, remote, true, "refs/heads/"+branch); err != nil {
			return err
		}
		// The push already drops refs/remotes/<remote>/<branch>; make sure.
		r.Git(ctx, "update-ref", "-d", "refs/remotes/"+remote+"/"+branch)
		return nil
	})
}

// ChooseFolder asks for a folder (the parent of a clone). "" when cancelled.
func (s *RemoteService) ChooseFolder(title string) (string, error) {
	return application.Get().Dialog.OpenFile().
		CanChooseFiles(false).
		CanChooseDirectories(true).
		CanCreateDirectories(true).
		SetTitle(title).
		SetButtonText("Choose").
		PromptForSingleSelection()
}

// CloneDefaults suggests a parent folder (the parent of the last project,
// else the home folder).
func (s *RemoteService) CloneDefaults() string {
	list := s.core.store.List()
	if len(list) > 0 {
		root := list[len(list)-1].Root
		if i := strings.LastIndexAny(root, `/\`); i > 0 {
			return root[:i]
		}
	}
	home, _ := os.UserHomeDir()
	return home
}

// CloneName guesses the folder name git would use for url.
func (s *RemoteService) CloneName(url string) string { return git.CloneName(url) }

// Clone clones url into parent/name, adds it as a project and returns its root.
func (s *RemoteService) Clone(ctx context.Context, url, parent, name string) (string, error) {
	window := windowName(ctx)
	var dest string
	err := RunOp(ctx, "", "Cloning "+url, func(ctx context.Context, progress func(string)) error {
		return withAuth(ctx, "", window, func(env []string) error {
			var err error
			dest, err = git.Clone(ctx, env, progress, url, parent, name)
			return err
		})
	})
	if err != nil {
		return "", err
	}
	return s.core.AddProject(ctx, dest)
}
