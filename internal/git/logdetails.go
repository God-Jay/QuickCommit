package git

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// CommitDetail is everything the Log's details pane shows about a commit.
type CommitDetail struct {
	Hash           string   `json:"hash"`
	Parents        []string `json:"parents"`
	Author         string   `json:"author"`
	AuthorEmail    string   `json:"authorEmail"`
	AuthorTime     int64    `json:"authorTime"` // Unix seconds
	Committer      string   `json:"committer"`
	CommitterEmail string   `json:"committerEmail"`
	CommitTime     int64    `json:"commitTime"`
	Message        string   `json:"message"` // full message
	Refs           []Ref    `json:"refs"`
	// Files changed by the commit; a merge is compared with its first parent.
	Files []CommitFileChange `json:"files"`
}

// CommitFileChange is one file changed between two revisions.
type CommitFileChange struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"` // renames and copies
	Status  Status `json:"status"`            // modified, added, deleted, renamed
}

// logCheckRev refuses revisions git could read as options.
func logCheckRev(rev string) error {
	if rev == "" || strings.HasPrefix(rev, "-") || strings.ContainsAny(rev, " \t\n\x00") {
		return fmt.Errorf("bad revision %q", rev)
	}
	return nil
}

// resolveLogCommit returns the full hash of a revision that names a commit.
func (r *Repo) resolveLogCommit(ctx context.Context, rev string) (string, error) {
	if err := logCheckRev(rev); err != nil {
		return "", err
	}
	out, err := r.Git(ctx, "rev-parse", "--verify", "--quiet", "--end-of-options", rev+"^{commit}")
	if err != nil {
		return "", fmt.Errorf("unknown revision %s", rev)
	}
	return strings.TrimSpace(string(out)), nil
}

// CommitDetails reads one commit and the files it changed.
func (r *Repo) CommitDetails(ctx context.Context, hash string) (*CommitDetail, error) {
	hash, err := r.resolveLogCommit(ctx, hash)
	if err != nil {
		return nil, err
	}
	out, err := r.Git(ctx, "show", "-s", "--decorate=full", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%D%x1f%B", hash)
	if err != nil {
		return nil, err
	}
	f := strings.SplitN(string(out), "\x1f", 10)
	if len(f) != 10 {
		return nil, fmt.Errorf("unexpected git show output")
	}
	d := &CommitDetail{
		Hash: f[0], Parents: strings.Fields(f[1]),
		Author: f[2], AuthorEmail: f[3],
		Committer: f[5], CommitterEmail: f[6],
		Refs:    parseRefs(f[8]),
		Message: strings.TrimRight(f[9], "\n"),
	}
	d.AuthorTime, _ = strconv.ParseInt(f[4], 10, 64)
	d.CommitTime, _ = strconv.ParseInt(f[7], 10, 64)
	from := ""
	if len(d.Parents) > 0 {
		from = d.Parents[0]
	}
	d.Files, err = r.ChangedFilesBetween(ctx, from, hash)
	if err != nil {
		return nil, err
	}
	return d, nil
}

// ChangedFilesBetween lists the files that differ between two revisions.
// from "" means the commit to has no parent (a root commit); to Worktree
// means the files on disk (tracked files only).
func (r *Repo) ChangedFilesBetween(ctx context.Context, from, to string) ([]CommitFileChange, error) {
	var args []string
	switch {
	case to == Worktree:
		if err := logCheckRev(from); err != nil {
			return nil, err
		}
		args = []string{"diff", "--no-ext-diff", "-M", "--name-status", "-z", "--end-of-options", from, "--"}
	case from == "":
		if err := logCheckRev(to); err != nil {
			return nil, err
		}
		args = []string{"diff-tree", "--root", "--no-commit-id", "-r", "-M", "--name-status", "-z", "--end-of-options", to, "--"}
	default:
		if err := logCheckRev(to); err != nil {
			return nil, err
		}
		if err := logCheckRev(from); err != nil {
			return nil, err
		}
		args = []string{"diff-tree", "-r", "-M", "--name-status", "-z", "--end-of-options", from, to, "--"}
	}
	out, err := r.Git(ctx, args...)
	if err != nil {
		return nil, err
	}
	return parseLogNameStatus(out), nil
}

// parseLogNameStatus reads `--name-status -z` output.
func parseLogNameStatus(out []byte) []CommitFileChange {
	files := []CommitFileChange{}
	parts := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	for i := 0; i < len(parts); i++ {
		code := parts[i]
		if code == "" {
			continue
		}
		switch code[0] {
		case 'R', 'C':
			if i+2 >= len(parts) {
				return files
			}
			st := StatusRenamed
			if code[0] == 'C' {
				st = StatusAdded
			}
			files = append(files, CommitFileChange{OldPath: parts[i+1], Path: parts[i+2], Status: st})
			i += 2
		default:
			if i+1 >= len(parts) {
				return files
			}
			st := StatusModified
			switch code[0] {
			case 'A':
				st = StatusAdded
			case 'D':
				st = StatusDeleted
			}
			files = append(files, CommitFileChange{Path: parts[i+1], Status: st})
			i++
		}
	}
	return files
}

// RefsContaining lists the branches that contain a commit (HEAD first when
// it does, as the IntelliJ Log lists it, then local and remote branches),
// then the tags.
func (r *Repo) RefsContaining(ctx context.Context, hash string) (branches, tags []string, err error) {
	hash, err = r.resolveLogCommit(ctx, hash)
	if err != nil {
		return nil, nil, err
	}
	out, err := r.Git(ctx, "for-each-ref", "--format=%(refname)", "--contains", hash, "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, nil, err
	}
	branches, tags = []string{}, []string{}
	if r.HasHead(ctx) {
		if _, err := r.Git(ctx, "merge-base", "--is-ancestor", hash, "HEAD"); err == nil {
			branches = append(branches, "HEAD")
		}
	}
	var remotes []string
	for _, ref := range strings.Fields(string(out)) {
		switch {
		case strings.HasPrefix(ref, "refs/heads/"):
			branches = append(branches, strings.TrimPrefix(ref, "refs/heads/"))
		case strings.HasPrefix(ref, "refs/remotes/"):
			if !strings.HasSuffix(ref, "/HEAD") {
				remotes = append(remotes, strings.TrimPrefix(ref, "refs/remotes/"))
			}
		case strings.HasPrefix(ref, "refs/tags/"):
			tags = append(tags, strings.TrimPrefix(ref, "refs/tags/"))
		}
	}
	return append(branches, remotes...), tags, nil
}

// FilesAtRevision lists every file path in a revision.
func (r *Repo) FilesAtRevision(ctx context.Context, rev string) ([]string, error) {
	if err := logCheckRev(rev); err != nil {
		return nil, err
	}
	out, err := r.Git(ctx, "ls-tree", "-r", "-z", "--name-only", "--end-of-options", rev)
	if err != nil {
		return nil, err
	}
	files := []string{}
	for _, p := range strings.Split(string(out), "\x00") {
		if p != "" {
			files = append(files, p)
		}
	}
	return files, nil
}

// CommitPatch returns the commits as an mbox patch series (oldest first),
// as `git format-patch --stdout` writes it.
func (r *Repo) CommitPatch(ctx context.Context, hashes []string) (string, error) {
	if len(hashes) == 0 {
		return "", errors.New("no commits")
	}
	var b strings.Builder
	for _, h := range hashes {
		full, err := r.resolveLogCommit(ctx, h)
		if err != nil {
			return "", err
		}
		out, err := r.Git(ctx, "format-patch", "-1", "--stdout", full)
		if err != nil {
			return "", err
		}
		b.Write(out)
	}
	return b.String(), nil
}

// ---- favourite branches -------------------------------------------------

// favoritesFile holds the starred branches, in the IDE's own data folder.
func (r *Repo) favoritesFile() string {
	return filepath.Join(r.GitDir, "quickcommit", "favorites.json")
}

type favoritesData struct {
	Branches []string `json:"branches"` // short names: main, origin/main
}

// FavoriteBranches returns the starred branch names.
func (r *Repo) FavoriteBranches() []string {
	var d favoritesData
	if b, err := os.ReadFile(r.favoritesFile()); err == nil {
		_ = json.Unmarshal(b, &d)
	}
	if d.Branches == nil {
		d.Branches = []string{}
	}
	return d.Branches
}

// SetFavoriteBranch stars or unstars a branch.
func (r *Repo) SetFavoriteBranch(name string, on bool) error {
	list := r.FavoriteBranches()
	i := slices.Index(list, name)
	switch {
	case on && i < 0:
		list = append(list, name)
	case !on && i >= 0:
		list = slices.Delete(list, i, i+1)
	default:
		return nil
	}
	b, err := json.MarshalIndent(favoritesData{Branches: list}, "", "  ")
	if err != nil {
		return err
	}
	file := r.favoritesFile()
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	tmp := file + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, file)
}
