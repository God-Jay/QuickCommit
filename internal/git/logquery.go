package git

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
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
	ID        string `json:"id"`        // pass to LogPage; changes when the result changes (also on collapsing)
	Total     int    `json:"total"`     // visible rows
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

// LogQuery is a computed query: the commits by date (children before parents) with their
// graph. Collapsed fragments hide some of them; rows are the visible ones.
type LogQuery struct {
	Result    LogQueryResult // guarded by mu once the query is cached
	baseID    string         // filter and refs; Result.ID adds the collapse version
	filterKey string
	hashes    []string // every commit, by full row
	index     map[string]int
	onHead    []bool
	perm      *permGraph

	mu      sync.Mutex
	view    *graphView
	version int
}

// ErrLogQueryExpired tells the caller to run its query again.
var ErrLogQueryExpired = errors.New("log query expired")

// LogCache keeps the last few queries of a repository. A query is reused
// while its filter and the refs are unchanged. Collapsed fragments are kept
// per filter, and restored in a new query when their commits are unchanged.
type LogCache struct {
	mu        sync.Mutex
	queries   []*LogQuery // most recent last
	collapsed map[string][]savedFragment
}

// savedFragment is a collapsed fragment by commit.
type savedFragment struct {
	up, down string
	middle   []string // sorted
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
		if q.baseID == id {
			c.mu.Unlock()
			return q, nil
		}
	}
	saved := c.collapsed[string(key)]
	c.mu.Unlock()
	q, err := r.buildLogQuery(ctx, f)
	if err != nil {
		return nil, err
	}
	q.baseID, q.filterKey = id, string(key)
	q.restore(saved)
	c.mu.Lock()
	c.queries = append(c.queries, q)
	if len(c.queries) > logCacheSize {
		c.queries = c.queries[len(c.queries)-logCacheSize:]
	}
	c.mu.Unlock()
	return q, nil
}

// Get returns a cached query by id, or nil when it has expired (or its
// fragments were collapsed or expanded since).
func (c *LogCache) Get(id string) *LogQuery {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, q := range c.queries {
		if q.Info().ID == id {
			return q
		}
	}
	return nil
}

// Info returns the current result of the query.
func (q *LogQuery) Info() LogQueryResult {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.Result
}

func (q *LogQuery) current() *graphView {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.view
}

// setView installs a view; mu is held, or the query isn't shared yet.
func (q *LogQuery) setView(v *graphView) {
	q.view = v
	q.Result.ID = q.baseID
	if q.version > 0 {
		q.Result.ID = fmt.Sprintf("%s.%d", q.baseID, q.version)
	}
	q.Result.Total = len(v.rows)
	q.Result.MaxWidth = v.width
}

// restore collapses the saved fragments whose commits are all still there.
func (q *LogQuery) restore(saved []savedFragment) {
	hidden := make([]bool, len(q.hashes))
	var dotted [][2]int32
	for _, s := range saved {
		u, ok1 := q.index[s.up]
		d, ok2 := q.index[s.down]
		if !ok1 || !ok2 || u >= d || hidden[u] || hidden[d] {
			continue
		}
		middle := q.perm.middle(int32(u), int32(d))
		if len(middle) == 0 || len(middle) != len(s.middle) {
			continue
		}
		hs := make([]string, len(middle))
		for i, n := range middle {
			hs[i] = q.hashes[n]
		}
		slices.Sort(hs)
		if !slices.Equal(hs, s.middle) || slices.ContainsFunc(middle, func(n int32) bool { return hidden[n] }) {
			continue
		}
		for _, n := range middle {
			hidden[n] = true
		}
		dotted = append(dotted, [2]int32{int32(u), int32(d)})
	}
	q.setView(newGraphView(q.perm, hidden, dotted))
}

// GraphHover lists the rows highlighted when the mouse is over a graph
// element; empty when clicking it would do nothing.
func (q *LogQuery) GraphHover(id string, t GraphTarget) ([]int, error) {
	q.mu.Lock()
	v, cur := q.view, q.Result.ID
	q.mu.Unlock()
	if cur != id {
		return nil, ErrLogQueryExpired
	}
	return v.hover(t), nil
}

// GraphClickResult is the outcome of clicking a graph element.
type GraphClickResult struct {
	Changed bool           `json:"changed"`
	Query   LogQueryResult `json:"query"`
	// Select is the commit to select instead of the clicked row's when
	// collapsing hid it: the fragment's upper end.
	Select string `json:"select"`
}

// GraphClick collapses the fragment of a node or edge into a dotted edge,
// or expands a dotted edge. clicked is the row the click was in.
func (c *LogCache) GraphClick(q *LogQuery, id string, clicked int, t GraphTarget) (*GraphClickResult, error) {
	q.mu.Lock()
	if q.Result.ID != id {
		q.mu.Unlock()
		return nil, ErrLogQueryExpired
	}
	old := q.view
	nv, upRow := old.click(t)
	if nv == nil {
		res := &GraphClickResult{Query: q.Result}
		q.mu.Unlock()
		return res, nil
	}
	q.version++
	q.setView(nv)
	res := &GraphClickResult{Changed: true, Query: q.Result}
	q.mu.Unlock()
	if clicked >= 0 && clicked < len(old.rows) && nv.vis[old.rows[clicked]] < 0 && upRow >= 0 {
		res.Select = q.hashes[old.rows[upRow]]
	}

	saved := make([]savedFragment, 0, len(nv.dotted))
	for _, d := range nv.dotted {
		middle := q.perm.middle(d[0], d[1])
		hs := make([]string, len(middle))
		for i, n := range middle {
			hs[i] = q.hashes[n]
		}
		slices.Sort(hs)
		saved = append(saved, savedFragment{up: q.hashes[d[0]], down: q.hashes[d[1]], middle: hs})
	}
	c.mu.Lock()
	if c.collapsed == nil {
		c.collapsed = map[string][]savedFragment{}
	}
	c.collapsed[q.filterKey] = saved
	c.mu.Unlock()
	return res, nil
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
			q.perm = newPermGraph(nil, nil)
			q.setView(newGraphView(q.perm, nil, nil))
			return q, nil
		}
	}

	out, err := r.Git(ctx, append([]string{"rev-list", "--date-order", "--parents"}, revs...)...)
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
	q.perm = newPermGraph(parents, r.graphRefs(ctx, index, q.Result.HeadHash))
	q.setView(newGraphView(q.perm, nil, nil))
	return q, nil
}

// graphRefs picks the ref each commit of a query is ordered and coloured by.
func (r *Repo) graphRefs(ctx context.Context, index map[string]int, head string) map[int32]graphRef {
	refs := map[int32]graphRef{}
	out, _ := r.Git(ctx, "for-each-ref", "--format=%(objectname) %(*objectname) %(refname)", "refs/heads", "refs/remotes", "refs/tags")
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Split(line, " ")
		if len(f) != 3 {
			continue
		}
		hash := f[0]
		if f[1] != "" {
			hash = f[1] // annotated tag: the commit
		}
		i, ok := index[hash]
		if !ok {
			continue
		}
		rank, name, ok := refRank(f[2])
		if !ok {
			continue
		}
		ref := graphRef{name: name, rank: rank, branch: rank < refRankTag}
		if cur, ok := refs[int32(i)]; ok {
			ref.branch = ref.branch || cur.branch
			if cur.rank < rank || (cur.rank == rank && cur.name <= name) {
				ref.name, ref.rank = cur.name, cur.rank
			}
		}
		refs[int32(i)] = ref
	}
	if i, ok := index[head]; ok {
		ref, ok := refs[int32(i)]
		if !ok {
			ref = graphRef{name: "HEAD", rank: refRankHead}
		}
		ref.branch = true
		refs[int32(i)] = ref
	}
	return refs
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

// Page returns visible rows [offset, offset+limit) with their commit details.
func (q *LogQuery) Page(ctx context.Context, r *Repo, offset, limit int) ([]LogRow, error) {
	v := q.current()
	if offset < 0 {
		offset = 0
	}
	end := offset + limit
	if end > len(v.rows) {
		end = len(v.rows)
	}
	if offset >= end {
		return []LogRow{}, nil
	}
	hashes := make([]string, end-offset)
	for i := range hashes {
		hashes[i] = q.hashes[v.rows[offset+i]]
	}
	out, err := r.gitWith(ctx, nil, []byte(strings.Join(hashes, "\n")+"\n"),
		"log", "--stdin", "--no-walk=unsorted", "--decorate=full", "--format="+logFormat)
	if err != nil {
		return nil, err
	}
	byHash := map[string]CommitInfo{}
	for _, c := range parseLog(string(out)) {
		byHash[c.Hash] = c
	}
	graph := v.graphRows(offset, end)
	rows := make([]LogRow, len(hashes))
	for i, h := range hashes {
		c, ok := byHash[h]
		if !ok {
			c = CommitInfo{Hash: h, Parents: []string{}, Refs: []Ref{}}
		}
		rows[i] = LogRow{Commit: c, Graph: graph[i], OnHead: q.onHead[v.rows[offset+i]]}
	}
	return rows, nil
}

// IndexOf returns the visible row of a commit (full hash or unique prefix),
// or -1 when it isn't in the query or is in a collapsed fragment.
func (q *LogQuery) IndexOf(hash string) int {
	v := q.current()
	if i, ok := q.index[hash]; ok {
		return int(v.vis[i])
	}
	if len(hash) >= 4 && len(hash) < 40 {
		for i, h := range q.hashes {
			if strings.HasPrefix(h, hash) {
				return int(v.vis[i])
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
