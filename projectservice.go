package main

import (
	"context"
	"errors"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/git"
)

// ProjectSummary is what a home-screen card and the menu bar panel show.
type ProjectSummary struct {
	Root       string          `json:"root"`
	Name       string          `json:"name"`
	Branch     git.BranchInfo  `json:"branch"`
	State      git.State       `json:"state"`
	Changes    int             `json:"changes"`   // tracked files that differ from HEAD
	Untracked  int             `json:"untracked"` //
	Conflicts  int             `json:"conflicts"` //
	LastCommit *git.CommitInfo `json:"lastCommit"`
	Error      string          `json:"error,omitempty"` // e.g. the folder was moved or deleted
	InMenuBar  bool            `json:"inMenuBar"`       // the menu bar panel shows it
	// Since is the menu bar's time filter (Unix ms; 0: none), and
	// SinceCounts the changes made on disk at or after it.
	Since       int64         `json:"since,omitempty"`
	SinceCounts *ChangeCounts `json:"sinceCounts,omitempty"`
}

// ChangeCounts counts changed files the way ProjectSummary does.
type ChangeCounts struct {
	Changes   int `json:"changes"`
	Untracked int `json:"untracked"`
	Conflicts int `json:"conflicts"`
}

func (n *ChangeCounts) add(c git.Change) {
	switch c.Status {
	case git.StatusUntracked:
		n.Untracked++
	case git.StatusConflict:
		n.Conflicts++
	default:
		n.Changes++
	}
}

// TabState is which project tabs are open; Active "" is the home tab.
type TabState struct {
	Open   []string `json:"open"`
	Active string   `json:"active"`
}

// ProjectService manages the project list.
type ProjectService struct{ core *Core }

// ServiceStartup starts the file watcher. (A service hook rather than the
// ApplicationStarted event, which the server build never sends.)
func (s *ProjectService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	go s.core.Start(context.WithoutCancel(ctx))
	return nil
}

// ServiceShutdown stops the file watcher.
func (s *ProjectService) ServiceShutdown() error {
	s.core.Stop()
	return nil
}

// List summarizes every project, in the user's order.
func (s *ProjectService) List(ctx context.Context) []ProjectSummary {
	projects := s.core.store.List()
	out := make([]ProjectSummary, len(projects))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for i, p := range projects {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			out[i] = s.summary(ctx, p.Root, p.Name)
		}()
	}
	wg.Wait()
	return out
}

// Summary summarizes one project.
func (s *ProjectService) Summary(ctx context.Context, root string) ProjectSummary {
	return s.summary(ctx, root, s.name(root))
}

// name is a project's display name, or root if it isn't a project.
func (s *ProjectService) name(root string) string {
	for _, p := range s.core.store.List() {
		if p.Root == root {
			return p.Name
		}
	}
	return root
}

func (s *ProjectService) summary(ctx context.Context, root, name string) ProjectSummary {
	sum, _, _ := s.read(ctx, root, name)
	return sum
}

// read summarizes a project and also returns the repository and the status
// it was read from; both are nil when sum.Error is set.
func (s *ProjectService) read(ctx context.Context, root, name string) (ProjectSummary, *git.Repo, *git.Snapshot) {
	sum := ProjectSummary{Root: root, Name: name, InMenuBar: s.core.store.InMenuBar(root)}
	r, err := s.core.repo(ctx, root)
	if err != nil {
		sum.Error = err.Error()
		return sum, nil, nil
	}
	snap, err := r.Snapshot(ctx)
	if err != nil {
		sum.Error = err.Error()
		return sum, nil, nil
	}
	sum.Branch = snap.Branch
	sum.State = r.State()
	var all ChangeCounts
	for _, c := range snap.Changes {
		all.add(c)
	}
	sum.Changes, sum.Untracked, sum.Conflicts = all.Changes, all.Untracked, all.Conflicts
	if sum.Since = s.since(root); sum.Since > 0 {
		r.FillChangeTimes(snap.Changes)
		sum.SinceCounts = &ChangeCounts{}
		for _, c := range snap.Changes {
			if c.Time >= sum.Since {
				sum.SinceCounts.add(c)
			}
		}
	}
	sum.LastCommit, _ = r.LastCommit(ctx)
	return sum, r, snap
}

// SetSince sets the menu bar's time filter for a project: its counts and
// details then take only the files changed on disk (modified, created or
// deleted) at or after since, in Unix ms; 0 clears it. It lasts until the
// app quits.
func (s *ProjectService) SetSince(root string, since int64) {
	if !s.core.store.Has(root) {
		return
	}
	s.core.mu.Lock()
	if since > 0 {
		s.core.since[root] = since
	} else {
		delete(s.core.since, root)
	}
	s.core.mu.Unlock()
	emit(EventRepoChanged, RepoEvent{Root: root}) // the panel and the details reload it
}

func (s *ProjectService) since(root string) int64 {
	s.core.mu.Lock()
	defer s.core.mu.Unlock()
	return s.core.since[root]
}

// Chosen is the outcome of Choose: both are "" when the user cancels.
type Chosen struct {
	Root    string `json:"root"`    // the project added
	NotRepo string `json:"notRepo"` // or the folder, when it isn't a repository yet: see Init
}

// Choose asks for a folder and adds the repository in it.
func (s *ProjectService) Choose(ctx context.Context) (Chosen, error) {
	dir, err := application.Get().Dialog.OpenFile().
		CanChooseFiles(false).
		CanChooseDirectories(true).
		CanCreateDirectories(false).
		SetTitle("Add a project folder").
		SetButtonText("Add").
		PromptForSingleSelection()
	if err != nil || dir == "" {
		return Chosen{}, err
	}
	return s.add(ctx, dir)
}

func (s *ProjectService) add(ctx context.Context, dir string) (Chosen, error) {
	root, err := s.core.AddProject(ctx, dir)
	if errors.Is(err, git.ErrNotRepo) {
		return Chosen{NotRepo: dir}, nil
	}
	return Chosen{Root: root}, err
}

// Init makes a folder a Git repository (git init), adds it as a project and
// returns its root. The files in it are not touched.
func (s *ProjectService) Init(ctx context.Context, dir string) (string, error) {
	return s.core.InitProject(ctx, dir)
}

// TakeOpenFailure returns the folder given on the command line that could not
// be opened, once; nil if there is none to tell the user about.
func (s *ProjectService) TakeOpenFailure() *OpenFailure {
	s.core.mu.Lock()
	defer s.core.mu.Unlock()
	f := s.core.failed
	s.core.failed = nil
	return f
}

// Add adds the repository containing path.
func (s *ProjectService) Add(ctx context.Context, path string) (string, error) {
	return s.core.AddProject(ctx, path)
}

// Remove forgets a project. Nothing on disk is changed.
func (s *ProjectService) Remove(root string) error {
	return s.core.RemoveProject(root)
}

// SetOrder sets the order the projects are listed in, on the home screen and
// in the menu bar panel alike.
func (s *ProjectService) SetOrder(roots []string) error {
	if err := s.core.store.SetOrder(roots); err != nil {
		return err
	}
	emit(EventProjectsChanged, "") // the menu bar panel reloads the list
	return nil
}

// SetInMenuBar shows a project in the menu bar panel or leaves it out.
func (s *ProjectService) SetInMenuBar(root string, show bool) error {
	if err := s.core.store.SetInMenuBar(root, show); err != nil {
		return err
	}
	emit(EventRepoChanged, RepoEvent{Root: root}) // every window reloads its summary
	return nil
}

// Tabs returns the tabs to restore.
func (s *ProjectService) Tabs() TabState {
	open, active := s.core.store.Tabs()
	return TabState{Open: open, Active: active}
}

// SetTabs remembers the open tabs for the next start.
func (s *ProjectService) SetTabs(tabs TabState) error {
	return s.core.store.SetTabs(tabs.Open, tabs.Active)
}
