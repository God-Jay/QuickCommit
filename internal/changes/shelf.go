package changes

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"quickcommit/internal/git"
)

// ShelvedFile is one file of a shelf entry.
type ShelvedFile struct {
	Path     string     `json:"path"`
	OrigPath string     `json:"origPath,omitempty"`
	Status   git.Status `json:"status"`
	Patch    string     `json:"patch"` // file name of its patch inside the entry's directory
}

// Shelf is one shelved set of changes, stored in
// <gitdir>/quickcommit/shelf/<id>/ as meta.json plus one patch per file.
type Shelf struct {
	ID         string        `json:"id"`
	Name       string        `json:"name"`
	Date       time.Time     `json:"date"`
	Base       string        `json:"base"`                 // HEAD when shelved
	Changelist string        `json:"changelist,omitempty"` // name of the list the files came from
	Files      []ShelvedFile `json:"files"`
}

func shelfDir(gitDir string) string { return filepath.Join(Dir(gitDir), "shelf") }

func entryDir(gitDir, id string) (string, error) {
	if id == "" || strings.ContainsAny(id, `/\.`) {
		return "", fmt.Errorf("bad shelf id %q", id)
	}
	return filepath.Join(shelfDir(gitDir), id), nil
}

// ListShelves returns every shelf entry, newest first.
func ListShelves(gitDir string) ([]Shelf, error) {
	entries, err := os.ReadDir(shelfDir(gitDir))
	if errors.Is(err, os.ErrNotExist) {
		return []Shelf{}, nil
	}
	if err != nil {
		return nil, err
	}
	list := []Shelf{}
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		s, err := readShelf(gitDir, e.Name())
		if err != nil {
			continue // half-written or hand-edited entry
		}
		list = append(list, *s)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Date.After(list[j].Date) })
	return list, nil
}

func readShelf(gitDir, id string) (*Shelf, error) {
	dir, err := entryDir(gitDir, id)
	if err != nil {
		return nil, err
	}
	var s Shelf
	b, err := os.ReadFile(filepath.Join(dir, "meta.json"))
	if err != nil {
		return nil, fmt.Errorf("no such shelf entry")
	}
	if err := jsonUnmarshal(b, &s); err != nil {
		return nil, err
	}
	s.ID = id
	return &s, nil
}

// ShelveOptions describes what to shelve.
type ShelveOptions struct {
	Paths      []string
	Name       string
	Changelist string // name recorded with the entry
}

// Shelve saves the changes of the given paths as patches, then rolls them
// back in the working tree. The patches are written before anything is
// rolled back; when the rollback fails the entry is kept and the error
// returned with it.
func Shelve(ctx context.Context, r *git.Repo, o ShelveOptions) (*Shelf, error) {
	patches, err := r.ChangePatches(ctx, o.Paths)
	if err != nil {
		return nil, err
	}
	if len(patches) == 0 {
		return nil, errors.New("nothing to shelve: the selected files have no changes")
	}
	name := strings.TrimSpace(o.Name)
	if name == "" {
		name = "Shelved changes"
	}
	s := &Shelf{ID: time.Now().UTC().Format("20060102-150405") + "-" + newID()[:6], Name: name, Date: time.Now(), Base: r.HeadOidOrEmpty(ctx), Changelist: o.Changelist}

	mu := lockFor(r.GitDir)
	mu.Lock()
	defer mu.Unlock()
	dir, _ := entryDir(r.GitDir, s.ID)
	tmp := filepath.Join(shelfDir(r.GitDir), ".tmp-"+s.ID)
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		return nil, err
	}
	var paths []string
	for i, p := range patches {
		f := ShelvedFile{Path: p.Change.Path, OrigPath: p.Change.OrigPath, Status: p.Change.Status, Patch: fmt.Sprintf("%03d.patch", i)}
		if err := os.WriteFile(filepath.Join(tmp, f.Patch), p.Patch, 0o644); err != nil {
			os.RemoveAll(tmp)
			return nil, err
		}
		s.Files = append(s.Files, f)
		paths = append(paths, f.Path)
	}
	if err := writeJSON(filepath.Join(tmp, "meta.json"), s); err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	if err := os.Rename(tmp, dir); err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	if err := r.RollbackPaths(ctx, paths, true); err != nil {
		return s, fmt.Errorf("the changes were shelved, but rolling them back failed: %w", err)
	}
	return s, nil
}

func (s *Shelf) patchOf(gitDir string, f ShelvedFile) ([]byte, error) {
	dir, err := entryDir(gitDir, s.ID)
	if err != nil {
		return nil, err
	}
	if strings.ContainsAny(f.Patch, `/\`) {
		return nil, fmt.Errorf("bad patch name %q", f.Patch)
	}
	return os.ReadFile(filepath.Join(dir, f.Patch))
}

// Unshelve applies the shelved patches of paths (all files when empty) to
// the working tree. It is all or nothing: on failure nothing changes and the
// entry is kept. Applied files are removed from the entry, and an empty
// entry is deleted. New files that were added to git when shelved are added
// again. It returns the applied paths.
func Unshelve(ctx context.Context, r *git.Repo, id string, paths []string) ([]string, error) {
	mu := lockFor(r.GitDir)
	mu.Lock()
	defer mu.Unlock()
	s, err := readShelf(r.GitDir, id)
	if err != nil {
		return nil, err
	}
	want := map[string]bool{}
	for _, p := range paths {
		want[p] = true
	}
	var patch bytes.Buffer
	var applied, toAdd []string
	var rest []ShelvedFile
	for _, f := range s.Files {
		if len(paths) > 0 && !want[f.Path] {
			rest = append(rest, f)
			continue
		}
		b, err := s.patchOf(r.GitDir, f)
		if err != nil {
			return nil, err
		}
		patch.Write(b)
		applied = append(applied, f.Path)
		if f.Status == git.StatusAdded {
			toAdd = append(toAdd, f.Path)
		}
	}
	if len(applied) == 0 {
		return nil, errors.New("no such files in the shelf")
	}
	if err := r.ApplyWorktreePatch(ctx, patch.Bytes(), git.WorktreeApplyOptions{}); err != nil {
		return nil, fmt.Errorf("the shelved changes do not apply to the working tree; the shelf is kept: %w", err)
	}
	var warn error
	if len(toAdd) > 0 {
		if err := r.AddPaths(ctx, toAdd); err != nil {
			warn = fmt.Errorf("unshelved, but adding new files to git failed: %w", err)
		}
	}
	dir, _ := entryDir(r.GitDir, id)
	if len(rest) == 0 {
		if err := os.RemoveAll(dir); err != nil && warn == nil {
			warn = err
		}
		return applied, warn
	}
	for _, f := range s.Files {
		if !containsFile(rest, f.Path) {
			os.Remove(filepath.Join(dir, f.Patch))
		}
	}
	s.Files = rest
	if err := writeJSON(filepath.Join(dir, "meta.json"), s); err != nil && warn == nil {
		warn = err
	}
	return applied, warn
}

func containsFile(files []ShelvedFile, path string) bool {
	for _, f := range files {
		if f.Path == path {
			return true
		}
	}
	return false
}

// DeleteShelf removes an entry and its patches.
func DeleteShelf(gitDir, id string) error {
	mu := lockFor(gitDir)
	mu.Lock()
	defer mu.Unlock()
	if _, err := readShelf(gitDir, id); err != nil {
		return err
	}
	dir, _ := entryDir(gitDir, id)
	return os.RemoveAll(dir)
}

// RenameShelf changes an entry's description.
func RenameShelf(gitDir, id, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("name is empty")
	}
	mu := lockFor(gitDir)
	mu.Lock()
	defer mu.Unlock()
	s, err := readShelf(gitDir, id)
	if err != nil {
		return err
	}
	s.Name = name
	dir, _ := entryDir(gitDir, id)
	return writeJSON(filepath.Join(dir, "meta.json"), s)
}

// ShelvedFileView is one shelved file for the viewer: both sides when they
// can be rebuilt from the base commit, and always the raw patch.
type ShelvedFileView struct {
	Diff  *git.DiffContent `json:"diff"`  // nil when the patch no longer applies to its base
	Patch string           `json:"patch"` // the stored patch text
	Error string           `json:"error,omitempty"`
}

// ShelvedFileDiff rebuilds a shelved file's before and after content.
func ShelvedFileDiff(ctx context.Context, r *git.Repo, id, path string) (*ShelvedFileView, error) {
	s, err := readShelf(r.GitDir, id)
	if err != nil {
		return nil, err
	}
	for _, f := range s.Files {
		if f.Path != path {
			continue
		}
		b, err := s.patchOf(r.GitDir, f)
		if err != nil {
			return nil, err
		}
		v := &ShelvedFileView{Patch: string(b)}
		d, err := r.PatchedContent(ctx, s.Base, b, git.Change{Path: f.Path, OrigPath: f.OrigPath, Status: f.Status})
		if err != nil {
			v.Error = err.Error()
		} else {
			v.Diff = d
		}
		return v, nil
	}
	return nil, fmt.Errorf("%s is not in this shelf entry", path)
}

// ShelfPatch returns the whole entry as one patch (for Create Patch).
func ShelfPatch(gitDir, id string) ([]byte, error) {
	s, err := readShelf(gitDir, id)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	for _, f := range s.Files {
		b, err := s.patchOf(gitDir, f)
		if err != nil {
			return nil, err
		}
		out.Write(b)
	}
	return out.Bytes(), nil
}
