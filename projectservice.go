package main

import (
	"context"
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

// List summarizes every project, in the order they were added.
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
	sum := ProjectSummary{Root: root, Name: name}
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
	for _, c := range snap.Changes {
		switch c.Status {
		case git.StatusUntracked:
			sum.Untracked++
		case git.StatusConflict:
			sum.Conflicts++
		default:
			sum.Changes++
		}
	}
	sum.LastCommit, _ = r.LastCommit(ctx)
	return sum, r, snap
}

// Choose asks for a folder and adds the repository in it. It returns the
// new project's root, or "" when the user cancels.
func (s *ProjectService) Choose(ctx context.Context) (string, error) {
	dir, err := application.Get().Dialog.OpenFile().
		CanChooseFiles(false).
		CanChooseDirectories(true).
		CanCreateDirectories(false).
		SetTitle("Add a Git repository").
		SetButtonText("Add").
		PromptForSingleSelection()
	if err != nil || dir == "" {
		return "", err
	}
	return s.core.AddProject(ctx, dir)
}

// Add adds the repository containing path.
func (s *ProjectService) Add(ctx context.Context, path string) (string, error) {
	return s.core.AddProject(ctx, path)
}

// Remove forgets a project. Nothing on disk is changed.
func (s *ProjectService) Remove(root string) error {
	return s.core.RemoveProject(root)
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
