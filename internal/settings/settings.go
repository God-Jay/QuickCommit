// Package settings holds the user's QuickCommit preferences, stored next to
// the project list in the user config directory.
package settings

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
)

// Checks are the optional before-commit checks (M1.6).
type Checks struct {
	Gofmt        bool   `json:"gofmt"`
	Goimports    bool   `json:"goimports"`
	GolangciLint bool   `json:"golangciLint"`
	GoTest       string `json:"goTest"` // package pattern for `go test`, e.g. "./..."; empty = off
}

// Settings are global, not per project.
type Settings struct {
	GitPath           string   `json:"gitPath"`           // empty = git from PATH
	UpdateMethod      string   `json:"updateMethod"`      // "merge" or "rebase", for Update Project and Pull
	ProtectedBranches []string `json:"protectedBranches"` // force push is refused to these
	AutoFetchMinutes  int      `json:"autoFetchMinutes"`  // 0 = off
	Checks            Checks   `json:"checks"`
}

// Defaults are used for anything not saved yet.
func Defaults() Settings {
	return Settings{UpdateMethod: "merge", ProtectedBranches: []string{"main", "master"}}
}

// Store is the persisted settings. Safe for concurrent use.
type Store struct {
	path string
	mu   sync.Mutex
	s    Settings
}

// Open loads settings from path; a missing file means Defaults.
func Open(path string) (*Store, error) {
	st := &Store{path: path, s: Defaults()}
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &st.s); err != nil {
		return nil, err
	}
	if st.s.UpdateMethod == "" {
		st.s.UpdateMethod = "merge"
	}
	return st, nil
}

func (st *Store) Get() Settings {
	st.mu.Lock()
	defer st.mu.Unlock()
	s := st.s
	s.ProtectedBranches = append([]string(nil), s.ProtectedBranches...)
	return s
}

// Set replaces the settings and saves them.
func (st *Store) Set(s Settings) error {
	if s.UpdateMethod != "rebase" {
		s.UpdateMethod = "merge"
	}
	if s.AutoFetchMinutes < 0 {
		s.AutoFetchMinutes = 0
	}
	st.mu.Lock()
	st.s = s
	st.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(st.path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := st.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, st.path)
}

// IsProtected reports whether force push to branch should be refused.
func (s Settings) IsProtected(branch string) bool {
	for _, b := range s.ProtectedBranches {
		if b == branch {
			return true
		}
	}
	return false
}
