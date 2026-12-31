// Package project keeps the list of repositories QuickCommit knows about,
// and which of them are open as tabs. It lives in the user's config
// directory, never inside a working tree.
package project

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// Project is one repository on the home screen.
type Project struct {
	Root    string `json:"root"` // absolute path of the working tree root
	Name    string `json:"name"`
	AddedAt int64  `json:"addedAt"` // Unix seconds
	// HideInMenuBar leaves it out of the menu bar panel; projects show there by default.
	HideInMenuBar bool `json:"hideInMenuBar,omitempty"`
}

type state struct {
	Projects  []Project `json:"projects"`
	OpenTabs  []string  `json:"openTabs"`
	ActiveTab string    `json:"activeTab"`
}

// Store is the persisted project list. It is safe for concurrent use.
type Store struct {
	path string
	mu   sync.Mutex
	st   state
}

// DefaultPath is <user config dir>/QuickCommit/projects.json, or
// $QUICKCOMMIT_CONFIG_DIR/projects.json when that is set (tests, dev runs).
func DefaultPath() (string, error) {
	if dir := os.Getenv("QUICKCOMMIT_CONFIG_DIR"); dir != "" {
		return filepath.Join(dir, "projects.json"), nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "QuickCommit", "projects.json"), nil
}

// Open loads the store at path; a missing file is an empty store.
func Open(path string) (*Store, error) {
	s := &Store{path: path}
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &s.st); err != nil {
		return nil, err
	}
	return s, nil
}

// List returns the projects in the user's order; new ones are added at the end.
func (s *Store) List() []Project {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.st.Projects)
}

// Has reports whether root is a known project.
func (s *Store) Has(root string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.indexOf(root) >= 0
}

// Add records a project. It returns false if it was already there.
func (s *Store) Add(root, name string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.indexOf(root) >= 0 {
		return false, nil
	}
	s.st.Projects = append(s.st.Projects, Project{Root: root, Name: name, AddedAt: time.Now().Unix()})
	return true, s.save()
}

// Remove forgets a project and closes its tab. The repository itself is untouched.
func (s *Store) Remove(root string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.indexOf(root)
	if i < 0 {
		return nil
	}
	s.st.Projects = slices.Delete(s.st.Projects, i, i+1)
	s.st.OpenTabs = slices.DeleteFunc(s.st.OpenTabs, func(t string) bool { return t == root })
	if s.st.ActiveTab == root {
		s.st.ActiveTab = ""
	}
	return s.save()
}

// SetOrder puts the projects in the order of roots. Unknown roots are
// ignored, and projects missing from roots (e.g. added meanwhile) keep their
// relative order after the rest.
func (s *Store) SetOrder(roots []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rank := func(p Project) int {
		if i := slices.Index(roots, p.Root); i >= 0 {
			return i
		}
		return len(roots)
	}
	slices.SortStableFunc(s.st.Projects, func(a, b Project) int { return rank(a) - rank(b) })
	return s.save()
}

// InMenuBar reports whether the menu bar panel shows the project.
func (s *Store) InMenuBar(root string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.indexOf(root)
	return i >= 0 && !s.st.Projects[i].HideInMenuBar
}

// SetInMenuBar shows a project in the menu bar panel or leaves it out.
func (s *Store) SetInMenuBar(root string, show bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.indexOf(root)
	if i < 0 || s.st.Projects[i].HideInMenuBar == !show {
		return nil
	}
	s.st.Projects[i].HideInMenuBar = !show
	return s.save()
}

// Tabs returns the open project tabs and the active one ("" is the home tab).
func (s *Store) Tabs() (open []string, active string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.st.OpenTabs), s.st.ActiveTab
}

// SetTabs records the open tabs, keeping only known projects.
func (s *Store) SetTabs(open []string, active string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tabs := []string{}
	for _, t := range open {
		if s.indexOf(t) >= 0 && !slices.Contains(tabs, t) {
			tabs = append(tabs, t)
		}
	}
	if !slices.Contains(tabs, active) {
		active = ""
	}
	s.st.OpenTabs, s.st.ActiveTab = tabs, active
	return s.save()
}

func (s *Store) indexOf(root string) int {
	return slices.IndexFunc(s.st.Projects, func(p Project) bool { return p.Root == root })
}

// save writes atomically: a crash never leaves a half-written file.
func (s *Store) save() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s.st, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".projects-*.json")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), s.path)
}
