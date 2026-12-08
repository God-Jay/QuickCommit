package changes

import (
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"

	"quickcommit/internal/git"
)

// DefaultID is the changelist that always exists ("Changes").
const DefaultID = "default"

// Changelist groups changed files, IDE-style. Git knows nothing about it.
type Changelist struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Comment string   `json:"comment,omitempty"`
	Files   []string `json:"files"` // changed paths assigned to this list
}

// Changelists is the stored state: every list, and the active one that new
// changes go to.
type Changelists struct {
	Active string       `json:"active"`
	Lists  []Changelist `json:"lists"`
}

func changelistsFile(gitDir string) string { return filepath.Join(Dir(gitDir), "changelists.json") }

func defaultChangelists() *Changelists {
	return &Changelists{Active: DefaultID, Lists: []Changelist{{ID: DefaultID, Name: "Changes", Files: []string{}}}}
}

// load reads the stored state and repairs anything a hand edit may break.
func load(gitDir string) (*Changelists, error) {
	cl := defaultChangelists()
	if err := readJSON(changelistsFile(gitDir), cl); err != nil {
		return nil, fmt.Errorf("reading changelists: %w", err)
	}
	hasDefault := false
	for i := range cl.Lists {
		if cl.Lists[i].ID == DefaultID {
			hasDefault = true
		}
		if cl.Lists[i].Files == nil {
			cl.Lists[i].Files = []string{}
		}
	}
	if !hasDefault {
		cl.Lists = append([]Changelist{{ID: DefaultID, Name: "Changes", Files: []string{}}}, cl.Lists...)
	}
	if cl.find(cl.Active) == nil {
		cl.Active = DefaultID
	}
	return cl, nil
}

// Load returns the changelists with files assigned to match the current
// changes: files that no longer differ from HEAD are dropped, and tracked
// changes that are in no list join the active one. Unversioned files stay
// out of every list unless they were moved into one.
func Load(gitDir string, current []git.Change) (*Changelists, error) {
	return Update(gitDir, current, nil)
}

// Update runs fn on the reconciled changelists and saves the result. A nil
// current skips the reconciliation.
func Update(gitDir string, current []git.Change, fn func(*Changelists) error) (*Changelists, error) {
	mu := lockFor(gitDir)
	mu.Lock()
	defer mu.Unlock()
	cl, err := load(gitDir)
	if err != nil {
		return nil, err
	}
	before := fmt.Sprint(*cl)
	cl.reconcile(current)
	if fn != nil {
		if err := fn(cl); err != nil {
			return nil, err
		}
		cl.reconcile(current)
	}
	if fmt.Sprint(*cl) != before {
		if err := writeJSON(changelistsFile(gitDir), cl); err != nil {
			return nil, err
		}
	}
	return cl, nil
}

func (cl *Changelists) find(id string) *Changelist {
	for i := range cl.Lists {
		if cl.Lists[i].ID == id {
			return &cl.Lists[i]
		}
	}
	return nil
}

// reconcile matches the lists to the current changes; nil means unknown and
// leaves the assignments alone.
func (cl *Changelists) reconcile(current []git.Change) {
	if current == nil {
		return
	}
	changed := map[string]git.Change{}
	for _, c := range current {
		changed[c.Path] = c
	}
	assigned := map[string]bool{}
	for i := range cl.Lists {
		l := &cl.Lists[i]
		kept := []string{}
		for _, f := range l.Files {
			if _, ok := changed[f]; ok && !assigned[f] {
				assigned[f] = true
				kept = append(kept, f)
			}
		}
		l.Files = kept
	}
	active := cl.find(cl.Active)
	for _, c := range current {
		if !assigned[c.Path] && c.Status != git.StatusUntracked {
			active.Files = append(active.Files, c.Path)
		}
	}
	for i := range cl.Lists {
		sort.Strings(cl.Lists[i].Files)
	}
}

func (cl *Changelists) checkName(name, except string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", errors.New("changelist name is empty")
	}
	if strings.EqualFold(name, "Unversioned Files") {
		return "", errors.New("that name is reserved")
	}
	for _, l := range cl.Lists {
		if l.ID != except && strings.EqualFold(l.Name, name) {
			return "", fmt.Errorf("a changelist named %q already exists", l.Name)
		}
	}
	return name, nil
}

// Create adds a changelist and returns its id.
func (cl *Changelists) Create(name, comment string, makeActive bool) (string, error) {
	name, err := cl.checkName(name, "")
	if err != nil {
		return "", err
	}
	id := newID()
	cl.Lists = append(cl.Lists, Changelist{ID: id, Name: name, Comment: comment, Files: []string{}})
	if makeActive {
		cl.Active = id
	}
	return id, nil
}

// Rename changes a list's name and comment.
func (cl *Changelists) Rename(id, name, comment string) error {
	l := cl.find(id)
	if l == nil {
		return errors.New("no such changelist")
	}
	name, err := cl.checkName(name, id)
	if err != nil {
		return err
	}
	l.Name, l.Comment = name, comment
	return nil
}

// Delete removes a list; its files move to the active list (to the
// default one when the deleted list was active).
func (cl *Changelists) Delete(id string) error {
	if id == DefaultID {
		return errors.New("the default changelist cannot be deleted")
	}
	l := cl.find(id)
	if l == nil {
		return errors.New("no such changelist")
	}
	files := l.Files
	if cl.Active == id {
		cl.Active = DefaultID
	}
	for i := range cl.Lists {
		if cl.Lists[i].ID == id {
			cl.Lists = append(cl.Lists[:i], cl.Lists[i+1:]...)
			break
		}
	}
	target := cl.find(cl.Active)
	target.Files = append(target.Files, files...)
	return nil
}

// SetActive makes id the list new changes go to.
func (cl *Changelists) SetActive(id string) error {
	if cl.find(id) == nil {
		return errors.New("no such changelist")
	}
	cl.Active = id
	return nil
}

// Move assigns paths to the list id, taking them out of any other list.
func (cl *Changelists) Move(paths []string, id string) error {
	target := cl.find(id)
	if target == nil {
		return errors.New("no such changelist")
	}
	moving := map[string]bool{}
	for _, p := range paths {
		moving[p] = true
	}
	for i := range cl.Lists {
		l := &cl.Lists[i]
		kept := []string{}
		for _, f := range l.Files {
			if !moving[f] {
				kept = append(kept, f)
			}
		}
		l.Files = kept
	}
	target = cl.find(id)
	target.Files = append(target.Files, paths...)
	return nil
}

// ListOf returns the id of the list path is in, or "".
func (cl *Changelists) ListOf(path string) string {
	for _, l := range cl.Lists {
		for _, f := range l.Files {
			if f == path {
				return l.ID
			}
		}
	}
	return ""
}
