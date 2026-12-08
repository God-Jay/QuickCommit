// Package changes keeps the IDE-level state of local changes that git does
// not know about: changelists, the shelf and the commit message history.
//
// Everything lives in <gitdir>/quickcommit/, never in the working tree.
package changes

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
)

// Dir is where the IDE data of a repository lives.
func Dir(gitDir string) string { return filepath.Join(gitDir, "quickcommit") }

// locks serialises read-modify-write cycles per repository: the main window
// and the commit window share this process.
var (
	locksMu sync.Mutex
	locks   = map[string]*sync.Mutex{}
)

func lockFor(gitDir string) *sync.Mutex {
	locksMu.Lock()
	defer locksMu.Unlock()
	m := locks[gitDir]
	if m == nil {
		m = &sync.Mutex{}
		locks[gitDir] = m
	}
	return m
}

// readJSON loads v from file; a missing file leaves v untouched.
func readJSON(file string, v any) error {
	b, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// writeJSON replaces file atomically.
func writeJSON(file string, v any) error {
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(file), ".tmp-*")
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
	return os.Rename(tmp.Name(), file)
}

func newID() string {
	var b [6]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
