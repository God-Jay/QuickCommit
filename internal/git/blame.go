package git

import (
	"context"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

// BlameCommit is a commit that last touched some lines of a blamed file.
type BlameCommit struct {
	Hash          string `json:"hash"`
	Author        string `json:"author"`
	AuthorMail    string `json:"authorMail"` // without the angle brackets
	AuthorTime    int64  `json:"authorTime"` // Unix seconds
	Committer     string `json:"committer"`
	CommitterTime int64  `json:"committerTime"`
	Summary       string `json:"summary"`
	// Previous is the commit before this one that touched the file, and
	// PreviousPath the file's name there (it follows renames). Empty for a
	// boundary (root) commit.
	Previous     string `json:"previous"`
	PreviousPath string `json:"previousPath"`
	Boundary     bool   `json:"boundary"`
	Uncommitted  bool   `json:"uncommitted"` // lines changed in the working tree
}

// BlameChunk is a run of consecutive lines last changed by one commit.
type BlameChunk struct {
	Hash      string `json:"hash"`
	Start     int    `json:"start"`     // first line in the blamed file, 1-based
	Count     int    `json:"count"`     //
	OrigStart int    `json:"origStart"` // first line in that commit's version of the file
	Path      string `json:"path"`      // the file's name in that commit
}

// Blame is `git blame --porcelain` for one file.
type Blame struct {
	Commits map[string]BlameCommit `json:"commits"`
	Chunks  []BlameChunk           `json:"chunks"`
	Lines   int                    `json:"lines"`
}

// hfUncommittedHash is how blame names lines that are not committed yet.
const hfUncommittedHash = "0000000000000000000000000000000000000000"

// BlameFile annotates path as it is at rev ("" or Worktree for the file on
// disk, where uncommitted lines get Uncommitted commits).
func (r *Repo) BlameFile(ctx context.Context, rev, path string) (*Blame, error) {
	if !filepath.IsLocal(filepath.FromSlash(path)) {
		return nil, fmt.Errorf("path outside the repository: %q", path)
	}
	args := []string{"blame", "--porcelain"}
	if rev != "" && rev != Worktree {
		if rev[0] == '-' {
			return nil, fmt.Errorf("bad revision %q", rev)
		}
		args = append(args, rev)
	}
	args = append(args, "--", path)
	out, err := r.Git(ctx, args...)
	if err != nil {
		return nil, err
	}
	return parseBlamePorcelain(string(out)), nil
}

func parseBlamePorcelain(out string) *Blame {
	b := &Blame{Commits: map[string]BlameCommit{}, Chunks: []BlameChunk{}}
	var cur *BlameCommit // commit of the group being read
	var chunk BlameChunk // the group being read
	inGroup := false
	lines := strings.Split(out, "\n")
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		if line == "" {
			continue
		}
		if line[0] == '\t' {
			// The content line ends a group header. Content lines of later
			// lines in the same group come with their own short header.
			if inGroup {
				b.addChunk(chunk)
				inGroup = false
			}
			b.Lines++
			continue
		}
		if !inGroup {
			// <hash> <orig-line> <final-line> [<lines-in-group>]
			f := strings.Fields(line)
			if len(f) < 3 || len(f[0]) < 40 {
				continue
			}
			orig, _ := strconv.Atoi(f[1])
			final, _ := strconv.Atoi(f[2])
			c, ok := b.Commits[f[0]]
			if !ok {
				c = BlameCommit{Hash: f[0], Uncommitted: f[0] == hfUncommittedHash}
			}
			b.Commits[f[0]] = c
			cur = &c
			chunk = BlameChunk{Hash: f[0], Start: final, Count: 1, OrigStart: orig}
			inGroup = true
			continue
		}
		key, val, _ := strings.Cut(line, " ")
		switch key {
		case "author":
			cur.Author = val
		case "author-mail":
			cur.AuthorMail = strings.TrimSuffix(strings.TrimPrefix(val, "<"), ">")
		case "author-time":
			cur.AuthorTime, _ = strconv.ParseInt(val, 10, 64)
		case "committer":
			cur.Committer = val
		case "committer-time":
			cur.CommitterTime, _ = strconv.ParseInt(val, 10, 64)
		case "summary":
			cur.Summary = val
		case "boundary":
			cur.Boundary = true
		case "previous":
			hash, name, _ := strings.Cut(val, " ")
			cur.Previous, cur.PreviousPath = hash, hfUnquotePath(name)
		case "filename":
			chunk.Path = hfUnquotePath(val)
		}
		b.Commits[cur.Hash] = *cur
	}
	// Chunks without a filename line reuse the commit's first one.
	paths := map[string]string{}
	for i := range b.Chunks {
		c := &b.Chunks[i]
		if c.Path != "" {
			if _, ok := paths[c.Hash]; !ok {
				paths[c.Hash] = c.Path
			}
		} else {
			c.Path = paths[c.Hash]
		}
	}
	return b
}

// addChunk appends a one-line group, merging it into the previous chunk
// when it continues it.
func (b *Blame) addChunk(c BlameChunk) {
	if n := len(b.Chunks); n > 0 {
		last := &b.Chunks[n-1]
		if last.Hash == c.Hash && last.Start+last.Count == c.Start && last.OrigStart+last.Count == c.OrigStart &&
			(c.Path == "" || c.Path == last.Path) {
			last.Count++
			return
		}
	}
	b.Chunks = append(b.Chunks, c)
}

// hfUnquotePath undoes git's C-style quoting of unusual file names.
func hfUnquotePath(s string) string {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		if u, err := strconv.Unquote(s); err == nil {
			return u
		}
		// Octal escapes of UTF-8 bytes are valid Go escapes too; anything
		// else falls back to the raw text.
	}
	return s
}
