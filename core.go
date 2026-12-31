package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/git"
	"quickcommit/internal/project"
	"quickcommit/internal/settings"
	"quickcommit/internal/watch"
)

// Events sent to the frontend.
const (
	EventRepoChanged     = "repo:changed"     // a repository's files or git state changed
	EventProjectsChanged = "projects:changed" // a project was added or removed, or the list reordered
	EventOpenProject     = "open-project"     // show this project's tab; Root "" is Home
	EventOpenFailed      = "open-failed"      // a folder given on the command line could not be opened; see TakeOpenFailure
)

// RepoEvent names the repository an event is about.
type RepoEvent struct {
	Root string `json:"root"`
}

// OpenFailure is a folder given on the command line that could not be opened.
type OpenFailure struct {
	Path    string `json:"path"`
	NotRepo bool   `json:"notRepo"` // only because it isn't a repository yet: offer to make it one
	Error   string `json:"error"`
}

func init() {
	application.RegisterEvent[string](EventOpenFailed)
	application.RegisterEvent[RepoEvent](EventRepoChanged)
	application.RegisterEvent[RepoEvent](EventOpenProject)
	application.RegisterEvent[string](EventProjectsChanged)
}

// Core is the state the services share: the project list, open repositories
// and the file watcher.
type Core struct {
	store    *project.Store
	settings *settings.Store
	watcher  *watch.Watcher

	// commitOnly is the single-dialog mode: only the allowed roots are watched.
	commitOnly bool

	mu      sync.Mutex
	repos   map[string]*git.Repo // opened repositories, by root
	allowed map[string]bool      // roots usable without being a project (the commit-only mode)
	failed  *OpenFailure         // waiting for the main window to show it (TakeOpenFailure)
	since   map[string]int64     // the menu bar's time filter per project, Unix ms (see ProjectService.SetSince)
}

func NewCore(store *project.Store, prefs *settings.Store) *Core {
	git.SetExecutable(prefs.Get().GitPath)
	c := &Core{store: store, settings: prefs, repos: map[string]*git.Repo{}, allowed: map[string]bool{}, since: map[string]int64{}}
	c.watcher = watch.New(func(root string) {
		emit(EventRepoChanged, RepoEvent{Root: root})
	})
	return c
}

// emit sends an event to every window, if the app is running.
func emit(name string, data any) {
	if app := application.Get(); app != nil {
		app.Event.Emit(name, data)
	}
}

// Start watches every known project (or, in commit-only mode, just the
// repository being committed).
func (c *Core) Start(ctx context.Context) {
	var roots []string
	if c.commitOnly {
		c.mu.Lock()
		for root := range c.allowed {
			roots = append(roots, root)
		}
		c.mu.Unlock()
	} else {
		for _, p := range c.store.List() {
			roots = append(roots, p.Root)
		}
	}
	for _, root := range roots {
		if r, err := c.repo(ctx, root); err == nil {
			c.watch(r)
		}
	}
}

func (c *Core) Stop() { c.watcher.Close() }

func (c *Core) watch(r *git.Repo) {
	if err := c.watcher.Watch(r.Root, r.GitDir); err != nil {
		log.Printf("watch %s: %v", r.Root, err)
	}
}

// Allow lets the commit-only mode use a repository that isn't a project.
func (c *Core) Allow(root string) {
	c.mu.Lock()
	c.allowed[root] = true
	c.mu.Unlock()
}

// repo returns the repository for a known root. Roots come from the
// frontend, so anything that isn't a project (or allowed) is refused.
func (c *Core) repo(ctx context.Context, root string) (*git.Repo, error) {
	c.mu.Lock()
	r, ok := c.repos[root]
	allowed := c.allowed[root]
	c.mu.Unlock()
	if ok {
		return r, nil
	}
	if !allowed && !c.store.Has(root) {
		return nil, fmt.Errorf("%s is not an open project", root)
	}
	r, err := git.Open(ctx, root)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	c.repos[root] = r
	c.mu.Unlock()
	return r, nil
}

// AddProject registers the repository containing dir and returns its root.
func (c *Core) AddProject(ctx context.Context, dir string) (string, error) {
	r, err := git.Open(ctx, dir)
	if err != nil {
		return "", err
	}
	added, err := c.store.Add(r.Root, filepath.Base(r.Root))
	if err != nil {
		return "", err
	}
	c.mu.Lock()
	c.repos[r.Root] = r
	c.mu.Unlock()
	if added {
		c.watch(r)
		emit(EventProjectsChanged, r.Root)
	}
	return r.Root, nil
}

// OpenFailed has the main window tell the user why path could not be opened,
// now or, when it is still starting, as soon as it can.
func (c *Core) OpenFailed(path string, err error) {
	log.Print(err)
	c.mu.Lock()
	c.failed = &OpenFailure{Path: path, NotRepo: errors.Is(err, git.ErrNotRepo), Error: err.Error()}
	c.mu.Unlock()
	emit(EventOpenFailed, path)
}

// InitProject makes dir a repository and registers it.
func (c *Core) InitProject(ctx context.Context, dir string) (string, error) {
	r, err := git.Init(ctx, dir)
	if err != nil {
		return "", err
	}
	return c.AddProject(ctx, r.Root)
}

// Repo is repo for other packages' services in this binary.
func (c *Core) Repo(ctx context.Context, root string) (*git.Repo, error) { return c.repo(ctx, root) }

// RemoveProject forgets a project; the repository on disk is untouched.
func (c *Core) RemoveProject(root string) error {
	if err := c.store.Remove(root); err != nil {
		return err
	}
	c.watcher.Unwatch(root)
	c.mu.Lock()
	delete(c.repos, root)
	delete(c.since, root)
	c.mu.Unlock()
	emit(EventProjectsChanged, root)
	return nil
}

// OpenTab adds root to the open tabs and makes it active.
func (c *Core) OpenTab(root string) error {
	open, _ := c.store.Tabs()
	return c.store.SetTabs(append(open, root), root)
}
