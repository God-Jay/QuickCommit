package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/git"
)

// RepoInfo describes the repository the dialog is working on.
type RepoInfo struct {
	Root    string `json:"root"`
	Name    string `json:"name"`
	Branch  string `json:"branch"`
	HasHead bool   `json:"hasHead"`
}

// GitService is the API the frontend calls.
type GitService struct {
	startDir string

	mu      sync.Mutex
	repo    *git.Repo
	openErr error
}

func NewGitService(startDir string) *GitService {
	return &GitService{startDir: startDir}
}

// ServiceStartup opens the repository given on the command line.
func (s *GitService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	repo, err := git.Open(ctx, s.startDir)
	s.mu.Lock()
	s.repo, s.openErr = repo, err
	s.mu.Unlock()
	return nil // a missing repo is shown in the UI, not a startup failure
}

func (s *GitService) current() (*git.Repo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.repo == nil {
		if s.openErr != nil {
			return nil, s.openErr
		}
		return nil, errors.New("no repository open")
	}
	return s.repo, nil
}

// Repo returns the open repository.
func (s *GitService) Repo(ctx context.Context) (*RepoInfo, error) {
	r, err := s.current()
	if err != nil {
		return nil, err
	}
	return &RepoInfo{
		Root:    r.Root,
		Name:    filepath.Base(r.Root),
		Branch:  r.Branch(ctx),
		HasHead: r.HasHead(ctx),
	}, nil
}

// ChooseRepo asks for a folder and opens the repository that contains it.
// It returns nil when the user cancels.
func (s *GitService) ChooseRepo(ctx context.Context) (*RepoInfo, error) {
	dir, err := application.Get().Dialog.OpenFile().
		CanChooseFiles(false).
		CanChooseDirectories(true).
		SetTitle("Choose a Git repository").
		SetButtonText("Open").
		PromptForSingleSelection()
	if err != nil {
		return nil, err
	}
	if dir == "" {
		return nil, nil
	}
	repo, err := git.Open(ctx, dir)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.repo, s.openErr = repo, nil
	s.mu.Unlock()
	return s.Repo(ctx)
}

// Status lists the changed files.
func (s *GitService) Status(ctx context.Context) ([]git.Change, error) {
	r, err := s.current()
	if err != nil {
		return nil, err
	}
	return r.Status(ctx)
}

// FileDiff returns both sides of one changed file.
func (s *GitService) FileDiff(ctx context.Context, change git.Change) (*git.DiffContent, error) {
	r, err := s.current()
	if err != nil {
		return nil, err
	}
	return r.FileDiff(ctx, change)
}

// LastCommitMessage returns HEAD's message, to prefill an amend.
func (s *GitService) LastCommitMessage(ctx context.Context) (string, error) {
	r, err := s.current()
	if err != nil {
		return "", err
	}
	return r.LastCommitMessage(ctx)
}

// Commit commits the checked files and prints git's summary to stdout, so a
// terminal that launched the dialog sees what happened after it closes.
func (s *GitService) Commit(ctx context.Context, opts git.CommitOptions) (*git.CommitResult, error) {
	r, err := s.current()
	if err != nil {
		return nil, err
	}
	res, err := r.Commit(ctx, opts)
	if err != nil {
		return nil, err
	}
	fmt.Println(res.Output)
	if res.Warning != "" {
		fmt.Println("warning:", res.Warning)
	}
	return res, nil
}
