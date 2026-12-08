package git

import (
	"bytes"
	"context"
	"fmt"
	"sort"
	"strings"
)

// Status is how a file differs from HEAD, combining staged and unstaged
// changes the way a commit dialog shows them.
type Status string

const (
	StatusModified  Status = "modified"
	StatusAdded     Status = "added"
	StatusDeleted   Status = "deleted"
	StatusRenamed   Status = "renamed"
	StatusUntracked Status = "untracked"
	StatusConflict  Status = "conflict"
)

// Change is one changed file in the working tree, compared with HEAD.
type Change struct {
	Path      string `json:"path"`               // path relative to the repo root, with forward slashes
	OrigPath  string `json:"origPath,omitempty"` // previous path, for renames
	Status    Status `json:"status"`
	Submodule bool   `json:"submodule"`
}

// Status lists every file whose working-tree content differs from HEAD.
//
// It ignores the split between staged and unstaged changes on purpose: the
// commit is built from the working tree in a temporary index (see Commit), so
// the user's own index never decides what gets committed.
func (r *Repo) Status(ctx context.Context) ([]Change, error) {
	out, err := r.Git(ctx, "--no-optional-locks", "status", "--porcelain=v2", "-z", "--untracked-files=all")
	if err != nil {
		return nil, err
	}
	changes, err := parseStatus(out)
	if err != nil {
		return nil, err
	}
	sort.Slice(changes, func(i, j int) bool { return changes[i].Path < changes[j].Path })
	return changes, nil
}

// parseStatus parses `git status --porcelain=v2 -z` output.
func parseStatus(out []byte) ([]Change, error) {
	changes := []Change{}
	fields := bytes.Split(out, []byte{0})
	for i := 0; i < len(fields); i++ {
		entry := string(fields[i])
		if entry == "" {
			continue
		}
		switch entry[0] {
		case '#', '!':
			// headers and ignored files
		case '?':
			changes = append(changes, Change{Path: entry[2:], Status: StatusUntracked})
		case '1':
			// 1 XY sub mH mI mW hH hI path
			p := strings.SplitN(entry, " ", 9)
			if len(p) != 9 {
				return nil, fmt.Errorf("bad status entry %q", entry)
			}
			if c, ok := ordinaryChange(p[1], p[8]); ok {
				c.Submodule = p[2][0] == 'S'
				changes = append(changes, c)
			}
		case '2':
			// 2 XY sub mH mI mW hH hI Xscore path NUL origPath
			p := strings.SplitN(entry, " ", 10)
			if len(p) != 10 || i+1 >= len(fields) {
				return nil, fmt.Errorf("bad status entry %q", entry)
			}
			i++
			orig := string(fields[i])
			if c, ok := renameChange(p[1], p[9], orig); ok {
				c.Submodule = p[2][0] == 'S'
				changes = append(changes, c)
			}
		case 'u':
			// u XY sub m1 m2 m3 mW h1 h2 h3 path
			p := strings.SplitN(entry, " ", 11)
			if len(p) != 11 {
				return nil, fmt.Errorf("bad status entry %q", entry)
			}
			changes = append(changes, Change{Path: p[10], Status: StatusConflict})
		default:
			return nil, fmt.Errorf("unknown status entry %q", entry)
		}
	}
	return changes, nil
}

// ordinaryChange folds the index (X) and worktree (Y) states into one status
// against HEAD.
func ordinaryChange(xy, path string) (Change, bool) {
	x, y := xy[0], xy[1]
	switch {
	case x == 'A' && y == 'D':
		return Change{}, false // added to the index, then deleted: nothing differs from HEAD
	case x == 'A':
		return Change{Path: path, Status: StatusAdded}, true
	case x == 'D' || y == 'D':
		return Change{Path: path, Status: StatusDeleted}, true
	default:
		return Change{Path: path, Status: StatusModified}, true
	}
}

// renameChange handles a staged rename (R) or copy (C).
func renameChange(xy, path, orig string) (Change, bool) {
	x, y := xy[0], xy[1]
	if y == 'D' {
		if x == 'R' {
			// renamed in the index, then the new file was deleted: the old one is gone
			return Change{Path: orig, Status: StatusDeleted}, true
		}
		return Change{}, false
	}
	if x == 'C' {
		return Change{Path: path, Status: StatusAdded}, true
	}
	return Change{Path: path, OrigPath: orig, Status: StatusRenamed}, true
}

// pathspecs returns the paths git must stage to commit c: both sides of a rename.
func (c Change) pathspecs() []string {
	if c.Status == StatusRenamed && c.OrigPath != "" {
		return []string{c.OrigPath, c.Path}
	}
	return []string{c.Path}
}
