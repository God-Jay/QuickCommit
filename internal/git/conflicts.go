package git

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ConflictKind says which sides of an unmerged path still have the file.
type ConflictKind string

const (
	ConflictBothModified  ConflictKind = "both-modified"   // base, ours and theirs
	ConflictBothAdded     ConflictKind = "both-added"      // ours and theirs, no base
	ConflictDeletedByUs   ConflictKind = "deleted-by-us"   // base and theirs
	ConflictDeletedByThem ConflictKind = "deleted-by-them" // base and ours
	ConflictAddedByUs     ConflictKind = "added-by-us"     // ours only
	ConflictAddedByThem   ConflictKind = "added-by-them"   // theirs only
	ConflictBothDeleted   ConflictKind = "both-deleted"    // base only
)

// Conflict is one unmerged path, from `git ls-files -u`.
type Conflict struct {
	Path      string       `json:"path"`
	Kind      ConflictKind `json:"kind"`
	HasBase   bool         `json:"hasBase"`   // stage 1
	HasOurs   bool         `json:"hasOurs"`   // stage 2
	HasTheirs bool         `json:"hasTheirs"` // stage 3
}

// Conflicts lists the unmerged paths, sorted.
func (r *Repo) Conflicts(ctx context.Context) ([]Conflict, error) {
	out, err := r.Git(ctx, "ls-files", "-u", "-z")
	if err != nil {
		return nil, err
	}
	byPath := map[string]*Conflict{}
	for _, rec := range strings.Split(string(out), "\x00") {
		// "<mode> <object> <stage>\t<path>"
		meta, path, ok := strings.Cut(rec, "\t")
		if !ok {
			continue
		}
		f := strings.Fields(meta)
		if len(f) != 3 {
			continue
		}
		c := byPath[path]
		if c == nil {
			c = &Conflict{Path: path}
			byPath[path] = c
		}
		switch f[2] {
		case "1":
			c.HasBase = true
		case "2":
			c.HasOurs = true
		case "3":
			c.HasTheirs = true
		}
	}
	list := make([]Conflict, 0, len(byPath))
	for _, c := range byPath {
		c.Kind = conflictKind(*c)
		list = append(list, *c)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Path < list[j].Path })
	return list, nil
}

func conflictKind(c Conflict) ConflictKind {
	switch {
	case c.HasOurs && c.HasTheirs && c.HasBase:
		return ConflictBothModified
	case c.HasOurs && c.HasTheirs:
		return ConflictBothAdded
	case c.HasTheirs && c.HasBase:
		return ConflictDeletedByUs
	case c.HasOurs && c.HasBase:
		return ConflictDeletedByThem
	case c.HasOurs:
		return ConflictAddedByUs
	case c.HasTheirs:
		return ConflictAddedByThem
	}
	return ConflictBothDeleted
}

// conflict re-reads one path's unmerged state from the index.
func (r *Repo) conflict(ctx context.Context, path string) (*Conflict, error) {
	list, err := r.Conflicts(ctx)
	if err != nil {
		return nil, err
	}
	for _, c := range list {
		if c.Path == path {
			return &c, nil
		}
	}
	return nil, fmt.Errorf("%s has no conflict (it may have been resolved already)", path)
}

// AcceptOurs resolves each path with our version: checked out and added, or
// removed when we deleted it.
func (r *Repo) AcceptOurs(ctx context.Context, paths []string) error {
	return r.acceptSide(ctx, paths, true)
}

// AcceptTheirs resolves each path with their version.
func (r *Repo) AcceptTheirs(ctx context.Context, paths []string) error {
	return r.acceptSide(ctx, paths, false)
}

func (r *Repo) acceptSide(ctx context.Context, paths []string, ours bool) error {
	for _, p := range paths {
		c, err := r.conflict(ctx, p)
		if err != nil {
			return err
		}
		has, flag := c.HasTheirs, "--theirs"
		if ours {
			has, flag = c.HasOurs, "--ours"
		}
		if has {
			if _, err := r.Git(ctx, "checkout", flag, "--", p); err != nil {
				return err
			}
			if _, err := r.Git(ctx, "add", "--", p); err != nil {
				return err
			}
			continue
		}
		// That side deleted the file: resolve as deleted.
		if _, err := r.Git(ctx, "rm", "--quiet", "--force", "--ignore-unmatch", "--", p); err != nil {
			return err
		}
	}
	return nil
}

// MergeInput is everything the three-pane merge tool needs for one file.
type MergeInput struct {
	Path        string       `json:"path"`
	Kind        ConflictKind `json:"kind"`
	BaseLines   []string     `json:"baseLines"`
	OursLines   []string     `json:"oursLines"`
	TheirsLines []string     `json:"theirsLines"`
	Chunks      []MergeChunk `json:"chunks"`
}

// MergeInput reads the base (:1), ours (:2) and theirs (:3) versions of a
// conflicted file and aligns them. Only text files where both sides exist
// can be merged this way.
func (r *Repo) MergeInput(ctx context.Context, path string) (*MergeInput, error) {
	c, err := r.conflict(ctx, path)
	if err != nil {
		return nil, err
	}
	if !c.HasOurs || !c.HasTheirs {
		return nil, fmt.Errorf("%s was deleted on one side: accept yours or theirs instead", path)
	}
	read := func(stage string, present bool) ([]string, error) {
		if !present {
			return []string{}, nil
		}
		fc, err := r.FileAt(ctx, ":"+stage, path)
		if err != nil {
			return nil, err
		}
		switch {
		case fc.Binary:
			return nil, fmt.Errorf("%s is a binary file: accept yours or theirs instead", path)
		case fc.TooLarge:
			return nil, fmt.Errorf("%s is too large to merge here", path)
		}
		return SplitLines(fc.Content), nil
	}
	in := &MergeInput{Path: path, Kind: c.Kind}
	if in.BaseLines, err = read("1", c.HasBase); err != nil {
		return nil, err
	}
	if in.OursLines, err = read("2", true); err != nil {
		return nil, err
	}
	if in.TheirsLines, err = read("3", true); err != nil {
		return nil, err
	}
	in.Chunks = Merge3(in.BaseLines, in.OursLines, in.TheirsLines)
	return in, nil
}

// ResolveConflict writes the merged content of a conflicted file and marks
// it resolved (`git add`).
func (r *Repo) ResolveConflict(ctx context.Context, path, content string) error {
	if _, err := r.conflict(ctx, path); err != nil {
		return err
	}
	if !filepath.IsLocal(filepath.FromSlash(path)) {
		return fmt.Errorf("path outside the repository: %q", path)
	}
	full := filepath.Join(r.Root, filepath.FromSlash(path))
	mode := os.FileMode(0o644)
	if st, err := os.Stat(full); err == nil {
		mode = st.Mode().Perm()
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(full, []byte(content), mode); err != nil {
		return err
	}
	_, err := r.Git(ctx, "add", "--", path)
	return err
}

// ConflictSides names what "ours" and "theirs" are in the current operation,
// for the merge tool's column titles.
type ConflictSides struct {
	State  State  `json:"state"`
	Ours   string `json:"ours"`
	Theirs string `json:"theirs"`
}

// Sides describes ours (:2) and theirs (:3) for the operation in progress.
// During a rebase, ours is the branch being rebased onto and theirs the
// commit being replayed.
func (r *Repo) Sides(ctx context.Context) ConflictSides {
	s := ConflictSides{State: r.State(), Ours: "Yours", Theirs: "Theirs"}
	describe := func(rev string) string {
		out, err := r.Git(ctx, "log", "-1", "--format=%h %s", rev, "--")
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	readHead := func(name string) string {
		b, err := os.ReadFile(filepath.Join(r.GitDir, name))
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(b))
	}
	branch := r.Branch(ctx)
	switch s.State {
	case StateMerging:
		s.Ours = branch
		if h := readHead("MERGE_HEAD"); h != "" {
			s.Theirs = describe(strings.Fields(h)[0])
		}
	case StateCherryPicking:
		s.Ours = branch
		s.Theirs = describe(readHead("CHERRY_PICK_HEAD"))
	case StateReverting:
		s.Ours = branch
		if d := describe(readHead("REVERT_HEAD")); d != "" {
			s.Theirs = "parent of " + d
		}
	case StateRebasing:
		onto := readHead("rebase-merge/onto")
		if onto == "" {
			onto = readHead("rebase-apply/onto")
		}
		if onto != "" {
			s.Ours = "onto " + describe(onto)
		}
		stopped := readHead("rebase-merge/stopped-sha")
		if stopped == "" {
			stopped = readHead("rebase-apply/original-commit")
		}
		if stopped != "" {
			s.Theirs = describe(stopped)
		}
	}
	if s.Ours == "" {
		s.Ours = "Yours"
	}
	if s.Theirs == "" {
		s.Theirs = "Theirs"
	}
	return s
}
