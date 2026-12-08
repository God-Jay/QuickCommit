package git

import (
	"context"
	"sort"
	"strconv"
	"strings"
)

// BranchRef is a local or remote-tracking branch.
type BranchRef struct {
	Name     string `json:"name"`     // main, origin/main
	Remote   bool   `json:"remote"`   //
	Current  bool   `json:"current"`  // HEAD is on this branch
	Upstream string `json:"upstream"` // for local branches: e.g. origin/main
	Hash     string `json:"hash"`
	Time     int64  `json:"time"` // committer time of the tip, Unix seconds
}

// Branches lists local branches, then remote-tracking ones, each by name.
func (r *Repo) Branches(ctx context.Context) ([]BranchRef, error) {
	out, err := r.Git(ctx, "for-each-ref",
		"--format=%(refname)%1f%(objectname)%1f%(upstream:short)%1f%(HEAD)%1f%(committerdate:unix)",
		"refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	branches := []BranchRef{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.Split(line, "\x1f")
		if len(f) != 5 {
			continue
		}
		b := BranchRef{Hash: f[1], Upstream: f[2], Current: f[3] == "*"}
		b.Time, _ = strconv.ParseInt(f[4], 10, 64)
		switch {
		case strings.HasPrefix(f[0], "refs/heads/"):
			b.Name = strings.TrimPrefix(f[0], "refs/heads/")
		case strings.HasPrefix(f[0], "refs/remotes/"):
			b.Name, b.Remote = strings.TrimPrefix(f[0], "refs/remotes/"), true
			if strings.HasSuffix(b.Name, "/HEAD") {
				continue // the symbolic origin/HEAD duplicates the default branch
			}
		default:
			continue
		}
		branches = append(branches, b)
	}
	sort.SliceStable(branches, func(i, j int) bool {
		if branches[i].Remote != branches[j].Remote {
			return !branches[i].Remote
		}
		return branches[i].Name < branches[j].Name
	})
	return branches, nil
}
