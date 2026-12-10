package main

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"quickcommit/internal/git"
)

// ProjectDetails is what the menu bar panel shows beside a project while the
// pointer rests on it. Everything but Summary is best effort: a git call that
// fails leaves its part empty.
type ProjectDetails struct {
	Summary    ProjectSummary   `json:"summary"`
	LastFetch  int64            `json:"lastFetch"`  // when the remotes were last fetched, Unix seconds; 0 if never
	Remotes    int              `json:"remotes"`    // how many remotes there are to fetch from
	Files      []git.Change     `json:"files"`      // the changed files (since Summary.Since), conflicts first, up to detailsFiles
	MoreFiles  int              `json:"moreFiles"`  // changed files left out of Files
	OlderFiles int              `json:"olderFiles"` // changed files hidden by the time filter: changed before Summary.Since
	Insertions int              `json:"insertions"` // lines added in tracked files, against HEAD
	Deletions  int              `json:"deletions"`  // lines removed in tracked files, against HEAD
	Incoming   []git.CommitInfo `json:"incoming"`   // upstream commits HEAD doesn't have, newest first
	Recent     []git.CommitInfo `json:"recent"`     // the latest commits on HEAD
	Unpushed   []string         `json:"unpushed"`   // hashes of Recent commits the upstream doesn't have
	Stashes    int              `json:"stashes"`    //
	LastStash  *git.Stash       `json:"lastStash"`  // the newest stash, nil if none
}

const (
	detailsFiles    = 200 // the card shows the first few until expanded
	detailsIncoming = 3
	detailsRecent   = 5
	detailsNewFiles = 1000 // new files whose lines are counted
)

// Details reads what the menu bar panel shows beside a project.
func (s *ProjectService) Details(ctx context.Context, root string) ProjectDetails {
	sum, r, snap := s.read(ctx, root, s.name(root))
	d := ProjectDetails{Summary: sum, Files: []git.Change{}, Incoming: []git.CommitInfo{}, Recent: []git.CommitInfo{}, Unpushed: []string{}}
	if r == nil {
		return d
	}
	if fi, err := os.Stat(filepath.Join(r.GitDir, "FETCH_HEAD")); err == nil {
		d.LastFetch = fi.ModTime().Unix()
	}
	if names, err := r.RemoteNames(ctx); err == nil {
		d.Remotes = len(names)
	}

	var files []git.Change
	for _, c := range snap.Changes {
		if sum.Since == 0 || c.Time >= sum.Since { // read set the times when filtering
			files = append(files, c)
		}
	}
	d.OlderFiles = len(snap.Changes) - len(files)
	shown := files // before the cap, for the line counts
	sort.SliceStable(files, func(i, j int) bool {
		return files[i].Status == git.StatusConflict && files[j].Status != git.StatusConflict
	})
	if len(files) > detailsFiles {
		d.MoreFiles = len(files) - detailsFiles
		files = files[:detailsFiles]
	}
	if files != nil {
		d.Files = files
	}

	// The lines added and removed in the files the filter keeps (all of them
	// without one): tracked files against HEAD, new files all added.
	counted := snap.Changes
	if sum.Since > 0 {
		counted = shown
	}
	var tracked bool
	var newFiles []string
	for _, c := range counted {
		switch {
		case c.Status == git.StatusUntracked && !c.Submodule:
			newFiles = append(newFiles, c.Path)
		case c.Status != git.StatusUntracked:
			tracked = true
		}
	}
	hasHead := snap.Branch.Oid != ""
	switch {
	case !hasHead || !tracked:
	case sum.Since == 0:
		if out, err := r.Git(ctx, "--no-optional-locks", "diff", "HEAD", "--shortstat"); err == nil {
			d.Insertions, d.Deletions = parseShortstat(string(out))
		}
	default:
		paths := map[string]bool{}
		for _, c := range counted {
			paths[c.Path] = true
			if c.OrigPath != "" {
				paths[c.OrigPath] = true
			}
		}
		if out, err := r.Git(ctx, "--no-optional-locks", "diff", "HEAD", "--numstat", "--no-renames", "-z"); err == nil {
			d.Insertions, d.Deletions = sumNumstat(out, paths)
		}
	}
	d.Insertions += r.NewFileLines(newFiles, detailsNewFiles)

	b := snap.Branch
	if b.Upstream != "" && b.Behind > 0 {
		if cs, err := r.CommitsBetween(ctx, "HEAD", b.Upstream, detailsIncoming); err == nil {
			d.Incoming = cs
		}
	}
	if hasHead {
		if cs, err := r.Log(ctx, detailsRecent, false); err == nil {
			d.Recent = cs
		}
	}
	if b.Upstream != "" && b.Ahead > 0 && len(d.Recent) > 0 {
		if cs, err := r.CommitsBetween(ctx, b.Upstream, "HEAD", len(d.Recent)); err == nil {
			for _, c := range cs {
				d.Unpushed = append(d.Unpushed, c.Hash)
			}
		}
	}

	if stashes, err := r.Stashes(ctx); err == nil && len(stashes) > 0 {
		d.Stashes = len(stashes)
		d.LastStash = &stashes[0]
	}
	return d
}

// sumNumstat adds up `git diff --numstat --no-renames -z` lines
// ("added\tdeleted\tpath", "-" for binary files) of the given paths.
func sumNumstat(out []byte, paths map[string]bool) (insertions, deletions int) {
	for _, entry := range strings.Split(string(out), "\x00") {
		added, rest, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		deleted, path, ok := strings.Cut(rest, "\t")
		if !ok || !paths[path] {
			continue
		}
		a, _ := strconv.Atoi(added) // "-" for binary: 0
		d, _ := strconv.Atoi(deleted)
		insertions += a
		deletions += d
	}
	return insertions, deletions
}

var shortstatRe = regexp.MustCompile(`(\d+) (insertion|deletion)`)

// parseShortstat reads the line counts from `git diff --shortstat`, e.g.
// " 3 files changed, 10 insertions(+), 2 deletions(-)".
func parseShortstat(out string) (insertions, deletions int) {
	for _, m := range shortstatRe.FindAllStringSubmatch(out, -1) {
		n, _ := strconv.Atoi(m[1])
		if m[2] == "insertion" {
			insertions = n
		} else {
			deletions = n
		}
	}
	return insertions, deletions
}
