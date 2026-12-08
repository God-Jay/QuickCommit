package git

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// LogFilter is what one Log tab shows.
//
// Branches and Paths shape the graph (git rewrites parents through the
// commits that touch the paths); the other filters only pick rows from it.
type LogFilter struct {
	// Revisions to start from: "refs/heads/main", "origin/main", "HEAD"…
	// Empty means every branch, remote branch and tag, plus HEAD.
	Branches []string `json:"branches"`
	Author   string   `json:"author"` // substring (or regex with Regex) of the author name or email
	Since    int64    `json:"since"`  // committer date, Unix seconds; 0 = no limit
	Until    int64    `json:"until"`  //
	Paths    []string `json:"paths"`  // files or directories, relative to the root
	// Text matches the commit message; a hex string of 4+ characters also
	// matches hash prefixes.
	Text          string `json:"text"`
	Regex         bool   `json:"regex"`
	CaseSensitive bool   `json:"caseSensitive"`
}

// LogQueryResult describes a computed query; rows are read with LogPage.
type LogQueryResult struct {
	ID        string `json:"id"`        // pass to LogPage; changes when the result changes
	Total     int    `json:"total"`     // rows
	MaxWidth  int    `json:"maxWidth"`  // widest graph row, in lanes
	Filtered  bool   `json:"filtered"`  // rows were picked by author/date/text, so the graph has no lines
	UserEmail string `json:"userEmail"` // git config user.email, to highlight own commits
	HeadHash  string `json:"headHash"`  // "" on an unborn branch
}

// LogRow is one row of the Log.
type LogRow struct {
	Commit CommitInfo `json:"commit"`
	Graph  GraphRow   `json:"graph"`
	OnHead bool       `json:"onHead"` // reachable from HEAD (the current branch)
}

// LogQuery is a computed query: the rows in topological order with their graph.
type LogQuery struct {
	Result LogQueryResult
	hashes []string
	index  map[string]int
	onHead []bool
	graph  *graph
}

// LogCache keeps the last few queries of a repository. A query is reused
// while its filter and the refs are unchanged.
type LogCache struct {
	mu      sync.Mutex
	queries []*LogQuery // most recent last
}

const logCacheSize = 6

// RefState fingerprints HEAD and every ref; it changes after commits,
// checkouts, fetches, resets…
func (r *Repo) RefState(ctx context.Context) string {
	out, _ := r.Git(ctx, "show-ref", "--head")
	branch, _ := r.Git(ctx, "symbolic-ref", "--quiet", "HEAD") // switching between branches on the same commit
	sum := sha1.Sum(append(out, branch...))
	return hex.EncodeToString(sum[:8])
}

// Query returns the query for filter, from the cache when the refs haven't changed.
func (c *LogCache) Query(ctx context.Context, r *Repo, f LogFilter) (*LogQuery, error) {
	key, _ := json.Marshal(f)
	id := fmt.Sprintf("%x-%s", sha1.Sum(key), r.RefState(ctx))
	c.mu.Lock()
	for _, q := range c.queries {
		if q.Result.ID == id {
			c.mu.Unlock()
			return q, nil
		}
	}
	c.mu.Unlock()
	q, err := r.buildLogQuery(ctx, f)
	if err != nil {
		return nil, err
	}
	q.Result.ID = id
	c.mu.Lock()
	c.queries = append(c.queries, q)
	if len(c.queries) > logCacheSize {
		c.queries = c.queries[len(c.queries)-logCacheSize:]
	}
	c.mu.Unlock()
	return q, nil
}

// Get returns a cached query by id, or nil when it has expired.
func (c *LogCache) Get(id string) *LogQuery {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, q := range c.queries {
		if q.Result.ID == id {
			return q
		}
	}
	return nil
}

// logRevArgs are the revisions and paths of a filter, ending with "-- paths".
func (r *Repo) logRevArgs(ctx context.Context, f LogFilter) ([]string, error) {
	var args []string
	if len(f.Branches) == 0 {
		args = append(args, "--branches", "--remotes", "--tags")
		if r.HasHead(ctx) {
			args = append(args, "HEAD")
		}
	} else {
		args = append(args, "--end-of-options")
		for _, b := range f.Branches {
			if b == "" || strings.HasPrefix(b, "-") {
				return nil, fmt.Errorf("bad branch %q", b)
			}
			args = append(args, b)
		}
	}
	args = append(args, "--")
	for _, p := range f.Paths {
		p = strings.Trim(strings.TrimSpace(p), "/")
		if p == "" {
			continue
		}
		args = append(args, p)
	}
	return args, nil
}

var logHexPrefix = regexp.MustCompile(`^[0-9a-fA-F]{4,40}$`)

func (r *Repo) buildLogQuery(ctx context.Context, f LogFilter) (*LogQuery, error) {
	q := &LogQuery{index: map[string]int{}}
	q.Result.UserEmail = strings.TrimSpace(string(logOut(r.Git(ctx, "config", "user.email"))))
	if r.HasHead(ctx) {
		q.Result.HeadHash = strings.TrimSpace(string(logOut(r.Git(ctx, "rev-parse", "HEAD"))))
	}
	revs, err := r.logRevArgs(ctx, f)
	if err != nil {
		return nil, err
	}
	if len(f.Branches) == 0 && q.Result.HeadHash == "" {
		// No commits at all unless some other ref exists.
		if out, _ := r.Git(ctx, "for-each-ref", "--count=1", "refs/heads", "refs/remotes", "refs/tags"); len(bytes.TrimSpace(out)) == 0 {
			q.graph = newGraph(nil)
			return q, nil
		}
	}

	out, err := r.Git(ctx, append([]string{"rev-list", "--topo-order", "--parents"}, revs...)...)
	if err != nil {
		return nil, err
	}
	var hashes []string
	var parentHashes [][]string
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		hashes = append(hashes, fields[0])
		parentHashes = append(parentHashes, fields[1:])
	}
	index := make(map[string]int, len(hashes))
	for i, h := range hashes {
		index[h] = i
	}

	// Current-branch rows: propagate from HEAD down the parent links, or ask
	// git when HEAD isn't part of this query.
	onHead := make([]bool, len(hashes))
	if q.Result.HeadHash != "" {
		if hi, ok := index[q.Result.HeadHash]; ok {
			onHead[hi] = true
			for i := hi; i < len(hashes); i++ {
				if !onHead[i] {
					continue
				}
				for _, p := range parentHashes[i] {
					if pi, ok := index[p]; ok {
						onHead[pi] = true
					}
				}
			}
		} else if len(hashes) > 0 {
			args := []string{"rev-list", "HEAD", "--"}
			args = append(args, revs[logIndexOf(revs, "--")+1:]...)
			if out, err := r.Git(ctx, args...); err == nil {
				for _, h := range strings.Fields(string(out)) {
					if i, ok := index[h]; ok {
						onHead[i] = true
					}
				}
			}
		}
	}

	// Row filters.
	keep, err := r.logRowFilter(ctx, f, revs, hashes)
	if err != nil {
		return nil, err
	}
	if keep != nil {
		q.Result.Filtered = true
		var kh []string
		var kp [][]string
		var ko []bool
		for i, h := range hashes {
			if keep[h] {
				kh = append(kh, h)
				kp = append(kp, nil) // picked rows aren't connected: no lines
				ko = append(ko, onHead[i])
			}
		}
		hashes, parentHashes, onHead = kh, kp, ko
		index = make(map[string]int, len(hashes))
		for i, h := range hashes {
			index[h] = i
		}
	}

	parents := make([][]int32, len(hashes))
	for i, ps := range parentHashes {
		for _, p := range ps {
			if pi, ok := index[p]; ok {
				parents[i] = append(parents[i], int32(pi))
			}
		}
	}
	q.hashes, q.index, q.onHead = hashes, index, onHead
	q.graph = newGraph(parents)
	q.Result.Total = len(hashes)
	q.Result.MaxWidth = q.graph.maxWidth
	return q, nil
}

// logRowFilter returns the commits matching the author, date and text
// filters, or nil when there are none.
func (r *Repo) logRowFilter(ctx context.Context, f LogFilter, revs, hashes []string) (map[string]bool, error) {
	text := strings.TrimSpace(f.Text)
	if f.Author == "" && f.Since == 0 && f.Until == 0 && text == "" {
		return nil, nil
	}
	matchOpts := func() []string {
		var o []string
		if f.Regex {
			o = append(o, "--extended-regexp")
		} else {
			o = append(o, "--fixed-strings")
		}
		if !f.CaseSensitive {
			o = append(o, "--regexp-ignore-case")
		}
		return o
	}
	revList := func(extra ...string) (map[string]bool, error) {
		args := append([]string{"rev-list"}, extra...)
		args = append(args, revs...)
		out, err := r.Git(ctx, args...)
		if err != nil {
			return nil, err
		}
		set := map[string]bool{}
		for _, h := range strings.Fields(string(out)) {
			set[h] = true
		}
		return set, nil
	}

	var keep map[string]bool
	if f.Author != "" || f.Since != 0 || f.Until != 0 {
		var extra []string
		if f.Author != "" {
			extra = append(extra, matchOpts()...)
			extra = append(extra, "--author="+f.Author)
		}
		if f.Since != 0 {
			extra = append(extra, "--since=@"+strconv.FormatInt(f.Since, 10)+" +0000")
		}
		if f.Until != 0 {
			extra = append(extra, "--until=@"+strconv.FormatInt(f.Until, 10)+" +0000")
		}
		set, err := revList(extra...)
		if err != nil {
			return nil, err
		}
		keep = set
	}
	if text != "" {
		extra := append(matchOpts(), "--grep="+text)
		set, err := revList(extra...)
		if err != nil {
			return nil, err
		}
		// Hash prefixes, several separated by spaces or commas.
		var prefixes []string
		for _, w := range strings.FieldsFunc(text, func(r rune) bool { return r == ' ' || r == ',' }) {
			if logHexPrefix.MatchString(w) {
				prefixes = append(prefixes, strings.ToLower(w))
			}
		}
		if len(prefixes) > 0 {
			for _, h := range hashes {
				for _, p := range prefixes {
					if strings.HasPrefix(h, p) {
						set[h] = true
					}
				}
			}
		}
		if keep == nil {
			keep = set
		} else {
			for h := range keep {
				if !set[h] {
					delete(keep, h)
				}
			}
		}
	}
	return keep, nil
}

// Page returns rows [offset, offset+limit) with their commit details.
func (q *LogQuery) Page(ctx context.Context, r *Repo, offset, limit int) ([]LogRow, error) {
	if offset < 0 {
		offset = 0
	}
	end := offset + limit
	if end > len(q.hashes) {
		end = len(q.hashes)
	}
	if offset >= end {
		return []LogRow{}, nil
	}
	hashes := q.hashes[offset:end]
	out, err := r.gitWith(ctx, nil, []byte(strings.Join(hashes, "\n")+"\n"),
		"log", "--stdin", "--no-walk=unsorted", "--decorate=full", "--format="+logFormat)
	if err != nil {
		return nil, err
	}
	byHash := map[string]CommitInfo{}
	for _, c := range parseLog(string(out)) {
		byHash[c.Hash] = c
	}
	graph := q.graph.rows(offset, end)
	rows := make([]LogRow, len(hashes))
	for i, h := range hashes {
		c, ok := byHash[h]
		if !ok {
			c = CommitInfo{Hash: h, Parents: []string{}, Refs: []Ref{}}
		}
		rows[i] = LogRow{Commit: c, Graph: graph[i], OnHead: q.onHead[offset+i]}
	}
	return rows, nil
}

// IndexOf returns the row of a commit (full hash or unique prefix), or -1.
func (q *LogQuery) IndexOf(hash string) int {
	if i, ok := q.index[hash]; ok {
		return i
	}
	if len(hash) >= 4 && len(hash) < 40 {
		for i, h := range q.hashes {
			if strings.HasPrefix(h, hash) {
				return i
			}
		}
	}
	return -1
}

func logOut(b []byte, _ error) []byte { return b }

func logIndexOf(s []string, v string) int {
	for i, x := range s {
		if x == v {
			return i
		}
	}
	return -1
}
