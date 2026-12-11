package git

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// lgCommit writes a file, commits it and returns the new HEAD hash.
func lgCommit(t *testing.T, r *Repo, path, content, msg string) string {
	t.Helper()
	write(t, r, path, content)
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-q", "--allow-empty", "-m", msg)
	return lgHead(t, r)
}

func lgHead(t *testing.T, r *Repo) string {
	t.Helper()
	return strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD"))
}

func lgSubjects(t *testing.T, r *Repo, rev string) []string {
	t.Helper()
	out := strings.TrimSpace(sh(t, r.Root, "git", "log", "--format=%s", rev))
	if out == "" {
		return nil
	}
	return strings.Split(out, "\n")
}

func lgQuery(t *testing.T, r *Repo, f LogFilter) (*LogQuery, []LogRow) {
	t.Helper()
	var c LogCache
	q, err := c.Query(ctx, r, f)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := q.Page(ctx, r, 0, 1000)
	if err != nil {
		t.Fatal(err)
	}
	return q, rows
}

func rowSubjects(rows []LogRow) []string {
	var s []string
	for _, r := range rows {
		s = append(s, r.Commit.Subject)
	}
	return s
}

// ---- graph ----------------------------------------------------------------

func testView(parents [][]int32, refs map[int32]graphRef) *graphView {
	return newGraphView(newPermGraph(parents, refs), nil, nil)
}

// edgeTo finds the half-line of row r from column pos toward the row above or below.
func edgeTo(row GraphRow, pos int, up bool) *GraphEdge {
	for i, e := range row.Edges {
		if e.Pos == pos && e.Up == up && !e.Arrow {
			return &row.Edges[i]
		}
	}
	return nil
}

func TestGraphLayoutLikeIntelliJ(t *testing.T) {
	// Rows (topo order):   0 merge(1,2)  1 a(3)  2 b(3)  3 base
	v := testView([][]int32{{1, 2}, {3}, {3}, {}}, nil)
	rows := v.graphRows(0, 4)
	if rows[0].Pos != 0 || rows[1].Pos != 0 || rows[2].Pos != 1 || rows[3].Pos != 0 {
		t.Fatalf("columns: %+v", rows)
	}
	// The merge's second line runs in column 1 past a, into b.
	if e := edgeTo(rows[0], 0, false); e == nil || len(rows[0].Edges) != 2 {
		t.Fatalf("merge: %+v", rows[0].Edges)
	}
	if e := edgeTo(rows[1], 1, true); e == nil || e.To != 0 || e.UpRow != 0 || e.DownRow != 2 {
		t.Fatalf("a row: %+v", rows[1].Edges)
	}
	// b goes back diagonally to the base in column 0.
	if e := edgeTo(rows[2], 1, false); e == nil || e.To != 0 || e.UpRow != 2 || e.DownRow != 3 {
		t.Fatalf("b row: %+v", rows[2].Edges)
	}
	// The first-parent chain of a head without branches gets the text colour,
	// the merged branch its layout index; edges take the branch's colour.
	if rows[0].Color != 0 || rows[3].Color != 0 || rows[2].Color != 2 || edgeTo(rows[0], 0, false) == nil {
		t.Fatalf("colours: %+v", rows)
	}
	for _, e := range rows[0].Edges {
		if e.DownRow == 2 && e.Color != 2 {
			t.Fatalf("merge edge colour: %+v", e)
		}
	}
	if v.width != 2 || rows[1].Width != 2 {
		t.Fatalf("width %d / %+v", v.width, rows[1])
	}

	// A head with a branch colours its chain by the branch name, as IntelliJ.
	v = testView([][]int32{{1}, {}}, map[int32]graphRef{0: {name: "feat/m0-app-shell", rank: refRankLocal, branch: true}})
	if got := v.graphRows(0, 2); got[0].Color != javaHash("feat/m0-app-shell") || got[1].Color != got[0].Color {
		t.Fatalf("branch colour: %+v", got)
	}
	if javaHash("HEAD") != 2213344 {
		t.Fatal("javaHash")
	}
}

func TestGraphHeadOrder(t *testing.T) {
	// main (row 2) is walked before the current branch (row 0) and keeps
	// its own colour; the branch merged into it is a later fragment.
	parents := [][]int32{{1}, {2}, {}}
	refs := map[int32]graphRef{
		0: {name: "feature", rank: refRankLocal, branch: true},
		2: {name: "main", rank: refRankMain, branch: true},
	}
	p := newPermGraph(parents, refs)
	if p.layout[2] != 1 || p.layout[0] != 2 || p.layout[1] != 2 {
		t.Fatalf("layout %v", p.layout)
	}
	if p.color[2] != javaHash("main") || p.color[0] != javaHash("feature") || p.color[1] != javaHash("feature") {
		t.Fatalf("colours %v", p.color)
	}
	// As GoLand: with main ahead of origin/main, the unpushed commit has
	// main's colour and the pushed ones origin/main's.
	parents = [][]int32{{1}, {2}, {}}
	refs = map[int32]graphRef{
		0: {name: "main", rank: refRankMain, branch: true},
		1: {name: "origin/main", rank: refRankRemoteMain, branch: true},
	}
	p = newPermGraph(parents, refs)
	if p.color[0] != javaHash("main") || p.color[1] != javaHash("origin/main") || p.color[2] != javaHash("origin/main") {
		t.Fatalf("unpushed colours %v", p.color)
	}
	if rank, name, ok := refRank("refs/remotes/origin/HEAD"); ok {
		t.Fatalf("origin/HEAD ranked %d %s", rank, name)
	}
	if rank, name, _ := refRank("refs/remotes/origin/master"); rank != refRankRemoteMain || name != "origin/master" {
		t.Fatal("remote main")
	}
}

// checkConnected verifies that every half-line going down from a row meets
// the matching half-line going up from the next one.
func checkConnected(t *testing.T, rows []GraphRow) {
	t.Helper()
	type half struct{ from, to, up, down int }
	for i := 0; i+1 < len(rows); i++ {
		var downs, ups []half
		for _, e := range rows[i].Edges {
			if !e.Up && !e.Arrow {
				downs = append(downs, half{e.Pos, e.To, e.UpRow, e.DownRow})
			}
		}
		for _, e := range rows[i+1].Edges {
			if e.Up && !e.Arrow {
				ups = append(ups, half{e.To, e.Pos, e.UpRow, e.DownRow})
			}
		}
		key := func(h []half) string {
			s := make([]string, len(h))
			for i, x := range h {
				s[i] = fmt.Sprint(x)
			}
			slices.Sort(s)
			return strings.Join(s, " ")
		}
		if key(downs) != key(ups) {
			t.Fatalf("rows %d/%d don't connect:\n%v\n%v", i, i+1, downs, ups)
		}
	}
}

func TestGraphPagesMatchFullWalk(t *testing.T) {
	// A long history with a side branch every 7 commits merged 3 later, and
	// a long-lived one merged 40 rows later.
	n := 2000
	parents := make([][]int32, n)
	for i := 0; i < n-1; i++ {
		parents[i] = []int32{int32(i + 1)}
		if i%7 == 0 && i+4 < n {
			parents[i] = append(parents[i], int32(i+4))
		}
		if i%100 == 50 && i+40 < n {
			parents[i] = append(parents[i], int32(i+40))
		}
	}
	v := testView(parents, nil)
	full := v.graphRows(0, n)
	for _, from := range []int{0, 1, 255, 256, 257, 900, 1999} {
		to := min(from+300, n)
		page := v.graphRows(from, to)
		for i := range page {
			a, b := fmt.Sprint(page[i]), fmt.Sprint(full[from+i])
			if a != b {
				t.Fatalf("row %d differs from page at %d:\n%s\n%s", from+i, from, a, b)
			}
		}
	}
	checkConnected(t, full)
	widest := 0
	for _, r := range full {
		widest = max(widest, r.Width)
	}
	if widest > v.width {
		t.Fatalf("width %d, widest row %d", v.width, widest)
	}
}

func TestGraphLongEdgesGetArrows(t *testing.T) {
	// 0 merges 50 (a side commit on 51); 1..49, 51.. is the first-parent line.
	n := 60
	parents := make([][]int32, n)
	for i := 0; i < n-1; i++ {
		parents[i] = []int32{int32(i + 1)}
	}
	parents[0] = append(parents[0], 50)
	parents[49] = []int32{51}
	v := testView(parents, nil)
	rows := v.graphRows(0, n)
	arrows := func(r int) (down, up int) {
		for _, e := range rows[r].Edges {
			if e.Arrow && e.Up {
				up++
			} else if e.Arrow {
				down++
			}
		}
		return
	}
	if d, _ := arrows(1); d != 1 || rows[1].Width != 2 {
		t.Fatalf("row 1: %+v", rows[1])
	}
	for r := 2; r < 49; r++ {
		if rows[r].Width != 1 {
			t.Fatalf("row %d shows the long edge: %+v", r, rows[r])
		}
	}
	if _, u := arrows(49); u != 1 {
		t.Fatalf("row 49: %+v", rows[49])
	}
	checkConnected(t, rows)
}

func TestGraphCollapseAndExpand(t *testing.T) {
	// 0 merge(6, 1); 1..5 a side branch; 6 base; 7 root.
	parents := [][]int32{{6, 1}, {2}, {3}, {4}, {5}, {6}, {7}, {}}
	v := testView(parents, nil)
	// Hovering inside the branch highlights all of it, ends included.
	if got := v.hover(GraphTarget{Up: 3, Down: -1}); !slices.Equal(got, []int{1, 2, 3, 4, 5}) {
		t.Fatalf("hover %v", got)
	}
	// From the base, the short merged branch closes into one fragment with the merge.
	if got := v.hover(GraphTarget{Up: 6, Down: -1}); !slices.Equal(got, []int{0, 1, 2, 3, 4, 5, 6, 7}) {
		t.Fatalf("hover base %v", got)
	}
	// Two unmerged branches on a root: nothing to collapse.
	if got := testView([][]int32{{2}, {2}, {}}, nil).hover(GraphTarget{Up: 0, Down: -1}); len(got) != 0 {
		t.Fatalf("hover fork %v", got)
	}
	// An edge works like the nodes it joins.
	if got := v.hover(GraphTarget{Up: 2, Down: 3}); !slices.Equal(got, []int{1, 2, 3, 4, 5}) {
		t.Fatalf("hover edge %v", got)
	}
	if got := v.hover(GraphTarget{Up: 2, Down: 4}); len(got) != 0 {
		t.Fatal("hover of a missing edge")
	}
	nv, up := v.click(GraphTarget{Up: 3, Down: -1})
	if nv == nil || up != 1 || len(nv.rows) != 5 || !slices.Equal(nv.rows, []int32{0, 1, 5, 6, 7}) {
		t.Fatalf("collapse: %+v up %d", nv, up)
	}
	rows := nv.graphRows(0, 5)
	if e := edgeTo(rows[1], rows[1].Pos, false); e == nil || !e.Dotted || e.DownRow != 2 {
		t.Fatalf("dotted edge: %+v", rows[1].Edges)
	}
	checkConnected(t, rows)
	// Hovering the dotted edge (or a node at its end) shows its ends.
	if got := nv.hover(GraphTarget{Up: 2, Down: -1}); !slices.Equal(got, []int{1, 2}) {
		t.Fatalf("hover dotted %v", got)
	}
	ev, _ := nv.click(GraphTarget{Up: 1, Down: 2, Dotted: true})
	if ev == nil || len(ev.rows) != 8 || len(ev.dotted) != 0 {
		t.Fatalf("expand: %+v", ev)
	}
	// Branch heads stay visible: with a branch on row 3, the fragment stops there.
	v = testView(parents, map[int32]graphRef{3: {name: "x", rank: refRankLocal, branch: true}})
	if got := v.hover(GraphTarget{Up: 4, Down: -1}); !slices.Equal(got, []int{3, 4, 5}) {
		t.Fatalf("hover with a branch %v", got)
	}
}

// ---- queries --------------------------------------------------------------

func TestLogQueryGraphFiltersAndPages(t *testing.T) {
	r := newRepo(t)
	base := lgCommit(t, r, "a.txt", "1\n", "base")
	sh(t, r.Root, "git", "switch", "-q", "-c", "feature")
	lgCommit(t, r, "f.txt", "f\n", "feature work")
	sh(t, r.Root, "git", "switch", "-q", "main")
	lgCommit(t, r, "docs/readme.md", "docs\n", "Docs: add readme")
	sh(t, r.Root, "git", "-c", "user.name=Other", "-c", "user.email=other@example.com", "merge", "-q", "--no-ff", "-m", "Merge feature", "feature")
	sh(t, r.Root, "git", "tag", "v1")

	q, rows := lgQuery(t, r, LogFilter{})
	if q.Result.Total != 4 || q.Result.UserEmail != "test@example.com" || q.Result.HeadHash != lgHead(t, r) || q.Result.Filtered {
		t.Fatalf("result %+v", q.Result)
	}
	if rows[0].Commit.Subject != "Merge feature" || rows[3].Commit.Hash != base {
		t.Fatalf("order: %v", rowSubjects(rows))
	}
	if !slices.Contains(rows[0].Commit.Refs, Ref{Name: "v1", Kind: RefTag}) || !slices.Contains(rows[0].Commit.Refs, Ref{Name: "main", Kind: RefBranch, Current: true}) {
		t.Fatalf("refs %+v", rows[0].Commit.Refs)
	}
	for _, row := range rows {
		if !row.OnHead {
			t.Fatalf("%s should be on HEAD", row.Commit.Subject)
		}
	}
	if q.Result.MaxWidth != 2 || len(rows[0].Graph.Edges) != 2 {
		t.Fatalf("graph %+v / %d", rows[0].Graph, q.Result.MaxWidth)
	}
	if q.IndexOf(base) != 3 || q.IndexOf(base[:7]) != 3 || q.IndexOf("ffffffff") != -1 {
		t.Fatal("IndexOf")
	}

	// Branch filter: only feature's history; HEAD isn't in it, but base is on HEAD.
	_, rows = lgQuery(t, r, LogFilter{Branches: []string{"refs/heads/feature"}})
	if got := rowSubjects(rows); !slices.Equal(got, []string{"feature work", "base"}) {
		t.Fatalf("feature: %v", got)
	}
	if rows[0].OnHead != true || !rows[1].OnHead {
		// feature work is merged into main, so both are reachable from HEAD.
		t.Fatalf("onHead %+v", rows)
	}
	sh(t, r.Root, "git", "switch", "-q", "-c", "other", base)
	lgCommit(t, r, "o.txt", "o\n", "other work")
	_, rows = lgQuery(t, r, LogFilter{Branches: []string{"main"}})
	if rows[0].OnHead || !rows[len(rows)-1].OnHead {
		t.Fatalf("main from other: %+v", rows)
	}
	sh(t, r.Root, "git", "switch", "-q", "main")

	// Path filter rewrites parents through matching commits.
	q, rows = lgQuery(t, r, LogFilter{Paths: []string{"docs"}})
	if got := rowSubjects(rows); !slices.Equal(got, []string{"Docs: add readme"}) || q.Result.Filtered {
		t.Fatalf("paths: %v", got)
	}

	// Text: fixed string, case-insensitive by default.
	q, rows = lgQuery(t, r, LogFilter{Text: "docs:"})
	if got := rowSubjects(rows); !slices.Equal(got, []string{"Docs: add readme"}) || !q.Result.Filtered {
		t.Fatalf("text: %v", got)
	}
	if _, rows = lgQuery(t, r, LogFilter{Text: "docs:", CaseSensitive: true}); len(rows) != 0 {
		t.Fatalf("case-sensitive: %v", rowSubjects(rows))
	}
	if _, rows = lgQuery(t, r, LogFilter{Text: "^(base|feature)", Regex: true}); !slices.Equal(rowSubjects(rows), []string{"feature work", "base"}) {
		t.Fatalf("regex: %v", rowSubjects(rows))
	}
	if _, rows = lgQuery(t, r, LogFilter{Text: "a.d", Regex: false}); len(rows) != 0 {
		t.Fatalf("fixed string matched as regex: %v", rowSubjects(rows))
	}
	// Hash prefix.
	if _, rows = lgQuery(t, r, LogFilter{Text: base[:8]}); !slices.Equal(rowSubjects(rows), []string{"base"}) {
		t.Fatalf("hash: %v", rowSubjects(rows))
	}
	// Author.
	if _, rows = lgQuery(t, r, LogFilter{Author: "other@"}); !slices.Equal(rowSubjects(rows), []string{"Merge feature"}) {
		t.Fatalf("author: %v", rowSubjects(rows))
	}
	// Dates: everything was committed just now.
	if _, rows = lgQuery(t, r, LogFilter{Until: 1000}); len(rows) != 0 {
		t.Fatalf("until: %v", rowSubjects(rows))
	}
	if _, rows = lgQuery(t, r, LogFilter{Since: 1000}); len(rows) != 5 {
		t.Fatalf("since: %v", rowSubjects(rows))
	}
	if _, err := (&LogCache{}).Query(ctx, r, LogFilter{Branches: []string{"--all"}}); err == nil {
		t.Fatal("option accepted as branch")
	}
}

func TestLogCacheReusesUntilRefsChange(t *testing.T) {
	r := newRepo(t)
	lgCommit(t, r, "a.txt", "1\n", "one")
	var c LogCache
	q1, err := c.Query(ctx, r, LogFilter{})
	if err != nil {
		t.Fatal(err)
	}
	q2, _ := c.Query(ctx, r, LogFilter{})
	if q1 != q2 || c.Get(q1.Result.ID) != q1 {
		t.Fatal("query not cached")
	}
	lgCommit(t, r, "a.txt", "2\n", "two")
	q3, _ := c.Query(ctx, r, LogFilter{})
	if q3.Result.ID == q1.Result.ID || q3.Result.Total != 2 {
		t.Fatalf("query not refreshed: %+v", q3.Result)
	}
	// Same commit, other branch: the "current branch" labels change.
	sh(t, r.Root, "git", "switch", "-q", "-c", "other")
	if q4, _ := c.Query(ctx, r, LogFilter{}); q4.Result.ID == q3.Result.ID {
		t.Fatal("query not refreshed after switching branches")
	}
	if q5, _ := c.Query(ctx, r, LogFilter{Text: "two"}); q5.Result.Total != 1 || !q5.Result.Filtered {
		t.Fatalf("filtered query from cache: %+v", q5.Result)
	}
}

func TestLogQueryCollapseBranch(t *testing.T) {
	r := newRepo(t)
	lgCommit(t, r, "a.txt", "1\n", "base")
	sh(t, r.Root, "git", "switch", "-q", "-c", "feature")
	for i := 1; i <= 4; i++ {
		lgCommit(t, r, "f.txt", fmt.Sprintf("%d\n", i), fmt.Sprintf("f%d", i))
	}
	sh(t, r.Root, "git", "switch", "-q", "main")
	lgCommit(t, r, "a.txt", "2\n", "main work")
	sh(t, r.Root, "git", "merge", "-q", "--no-ff", "-m", "Merge feature", "feature")
	sh(t, r.Root, "git", "branch", "-D", "-q", "feature")

	var c LogCache
	q, err := c.Query(ctx, r, LogFilter{})
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := q.Page(ctx, r, 0, 100)
	if got := rowSubjects(rows); !slices.Equal(got, []string{"Merge feature", "main work", "f4", "f3", "f2", "f1", "base"}) {
		t.Fatalf("order %v", got)
	}
	id := q.Info().ID
	if got, _ := q.GraphHover(id, GraphTarget{Up: 3, Down: -1}); !slices.Equal(got, []int{2, 3, 4, 5}) {
		t.Fatalf("hover %v", got)
	}
	f3 := rows[3].Commit.Hash
	res, err := c.GraphClick(q, id, 3, GraphTarget{Up: 3, Down: -1})
	if err != nil || !res.Changed || res.Query.Total != 5 || res.Query.ID == id || res.Select != rows[2].Commit.Hash {
		t.Fatalf("click %+v %v", res, err)
	}
	if c.Get(id) != nil || c.Get(res.Query.ID) != q || q.IndexOf(f3) != -1 || q.IndexOf(rows[1].Commit.Hash) != 1 {
		t.Fatal("ids and rows after collapsing")
	}
	if _, err := q.GraphHover(id, GraphTarget{Up: 0, Down: -1}); err != ErrLogQueryExpired {
		t.Fatal("old id still works")
	}
	rows2, _ := q.Page(ctx, r, 0, 100)
	if got := rowSubjects(rows2); !slices.Equal(got, []string{"Merge feature", "main work", "f4", "f1", "base"}) {
		t.Fatalf("collapsed %v", got)
	}
	// A new commit elsewhere: the next query keeps the fragment collapsed.
	lgCommit(t, r, "a.txt", "3\n", "after")
	q2, _ := c.Query(ctx, r, LogFilter{})
	if q2 == q || q2.Info().Total != 6 {
		t.Fatalf("restored: %+v", q2.Info())
	}
	// Clicking the dotted edge's end expands it.
	res, err = c.GraphClick(q2, q2.Info().ID, 3, GraphTarget{Up: 3, Down: -1})
	if err != nil || !res.Changed || res.Query.Total != 8 || res.Select != "" {
		t.Fatalf("expand %+v %v", res, err)
	}
}

func TestLogQueryEmptyRepoAndPaging(t *testing.T) {
	r := newRepo(t)
	q, rows := lgQuery(t, r, LogFilter{})
	if q.Result.Total != 0 || len(rows) != 0 {
		t.Fatalf("empty repo: %+v", q.Result)
	}
	for i := 0; i < 30; i++ {
		lgCommit(t, r, "a.txt", fmt.Sprint(i), fmt.Sprintf("c%d", i))
	}
	q, _ = lgQuery(t, r, LogFilter{})
	page, err := q.Page(ctx, r, 10, 5)
	if err != nil || len(page) != 5 || page[0].Commit.Subject != "c19" || page[4].Commit.Subject != "c15" {
		t.Fatalf("page: %v %v", rowSubjects(page), err)
	}
	if page, _ := q.Page(ctx, r, 28, 10); len(page) != 2 {
		t.Fatalf("last page: %d", len(page))
	}
}

// ---- details --------------------------------------------------------------

func TestCommitDetailsAndFiles(t *testing.T) {
	r := newRepo(t)
	root := lgCommit(t, r, "old.txt", "rename me\nwith enough content to detect\n", "root")
	write(t, r, "keep.txt", "k\n")
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-qm", "add keep")
	sh(t, r.Root, "git", "mv", "old.txt", "new.txt")
	write(t, r, "keep.txt", "k2\n")
	write(t, r, "added.txt", "a\n")
	sh(t, r.Root, "git", "add", "-A")
	sh(t, r.Root, "git", "commit", "-qm", "subject\n\nbody line")
	head := lgHead(t, r)

	d, err := r.CommitDetails(ctx, head[:10])
	if err != nil {
		t.Fatal(err)
	}
	if d.Hash != head || d.Message != "subject\n\nbody line" || d.Author != "Test" || d.CommitterEmail != "test@example.com" || d.AuthorTime == 0 {
		t.Fatalf("details %+v", d)
	}
	want := []CommitFileChange{
		{Path: "added.txt", Status: StatusAdded},
		{Path: "keep.txt", Status: StatusModified},
		{Path: "new.txt", OldPath: "old.txt", Status: StatusRenamed},
	}
	if fmt.Sprint(d.Files) != fmt.Sprint(want) {
		t.Fatalf("files %+v", d.Files)
	}
	// Root commit: everything added.
	d, err = r.CommitDetails(ctx, root)
	if err != nil || len(d.Files) != 1 || d.Files[0] != (CommitFileChange{Path: "old.txt", Status: StatusAdded}) {
		t.Fatalf("root files %+v %v", d, err)
	}
	// Merge: against the first parent.
	sh(t, r.Root, "git", "switch", "-q", "-c", "side", root)
	lgCommit(t, r, "side.txt", "s\n", "side")
	sh(t, r.Root, "git", "switch", "-q", "main")
	sh(t, r.Root, "git", "merge", "-q", "--no-ff", "-m", "merge side", "side")
	d, err = r.CommitDetails(ctx, "HEAD")
	if err != nil || len(d.Parents) != 2 || len(d.Files) != 1 || d.Files[0].Path != "side.txt" {
		t.Fatalf("merge files %+v %v", d, err)
	}
	if _, err := r.CommitDetails(ctx, "--output=x"); err == nil {
		t.Fatal("option accepted as revision")
	}

	// Two commits, and a commit against the working tree.
	files, err := r.ChangedFilesBetween(ctx, root, head)
	if err != nil || len(files) != 3 {
		t.Fatalf("between: %+v %v", files, err)
	}
	write(t, r, "keep.txt", "local\n")
	files, err = r.ChangedFilesBetween(ctx, head, Worktree)
	if err != nil || !slices.Contains(files, CommitFileChange{Path: "keep.txt", Status: StatusModified}) || !slices.Contains(files, CommitFileChange{Path: "side.txt", Status: StatusAdded}) {
		t.Fatalf("worktree: %+v %v", files, err)
	}

	// Repository at a revision.
	tree, err := r.FilesAtRevision(ctx, root)
	if err != nil || !slices.Equal(tree, []string{"old.txt"}) {
		t.Fatalf("tree %v %v", tree, err)
	}
}

func TestRefsContainingAndPushed(t *testing.T) {
	upstream := newRepo(t)
	first := lgCommit(t, upstream, "a.txt", "1\n", "first")
	clone := t.TempDir()
	sh(t, clone, "git", "clone", "-q", upstream.Root, ".")
	sh(t, clone, "git", "config", "user.name", "Test")
	sh(t, clone, "git", "config", "user.email", "test@example.com")
	r, err := Open(ctx, clone)
	if err != nil {
		t.Fatal(err)
	}
	local := lgCommit(t, r, "b.txt", "2\n", "local")
	sh(t, clone, "git", "tag", "t1", first)
	sh(t, clone, "git", "branch", "topic", local)

	branches, tags, err := r.RefsContaining(ctx, first)
	if err != nil || !slices.Equal(branches, []string{"HEAD", "main", "topic", "origin/main"}) || !slices.Equal(tags, []string{"t1"}) {
		t.Fatalf("contained: %v %v %v", branches, tags, err)
	}
	branches, _, _ = r.RefsContaining(ctx, local)
	if !slices.Equal(branches, []string{"HEAD", "main", "topic"}) {
		t.Fatalf("local contained: %v", branches)
	}
	// Not in HEAD: HEAD is left out.
	sh(t, clone, "git", "switch", "-q", "--detach", first)
	branches, _, _ = r.RefsContaining(ctx, local)
	if !slices.Equal(branches, []string{"main", "topic"}) {
		t.Fatalf("contained, HEAD elsewhere: %v", branches)
	}
	sh(t, clone, "git", "switch", "-q", "main")

	info, err := r.PushedCommits(ctx, []string{first, local})
	if err != nil || info.Upstream != "origin/main" || !slices.Equal(info.Pushed, []string{first}) {
		t.Fatalf("pushed: %+v %v", info, err)
	}
	sh(t, clone, "git", "switch", "-q", "topic")
	if info, _ := r.PushedCommits(ctx, []string{first}); info.Upstream != "" || len(info.Pushed) != 0 {
		t.Fatalf("no upstream: %+v", info)
	}
}

func TestCommitPatch(t *testing.T) {
	r := newRepo(t)
	lgCommit(t, r, "a.txt", "1\n", "one")
	h := lgCommit(t, r, "a.txt", "2\n", "two")
	patch, err := r.CommitPatch(ctx, []string{h})
	if err != nil || !strings.Contains(patch, "Subject: [PATCH] two") || !strings.Contains(patch, "-1\n+2\n") {
		t.Fatalf("patch %q %v", patch, err)
	}
	// It applies to the parent.
	sh(t, r.Root, "git", "reset", "-q", "--hard", "HEAD~1")
	if err := os.WriteFile(filepath.Join(t.TempDir(), "x"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := r.gitWith(ctx, nil, []byte(patch), "am", "-q"); err != nil {
		t.Fatal(err)
	}
	if got := lgSubjects(t, r, "HEAD"); got[0] != "two" {
		t.Fatalf("am: %v", got)
	}
}

func TestFavoriteBranches(t *testing.T) {
	r := newRepo(t)
	if f := r.FavoriteBranches(); len(f) != 0 {
		t.Fatalf("initial %v", f)
	}
	if err := r.SetFavoriteBranch("main", true); err != nil {
		t.Fatal(err)
	}
	r.SetFavoriteBranch("origin/dev", true)
	r.SetFavoriteBranch("main", true)
	if f := r.FavoriteBranches(); !slices.Equal(f, []string{"main", "origin/dev"}) {
		t.Fatalf("after add %v", f)
	}
	r.SetFavoriteBranch("main", false)
	if f := r.FavoriteBranches(); !slices.Equal(f, []string{"origin/dev"}) {
		t.Fatalf("after remove %v", f)
	}
	if _, err := os.Stat(filepath.Join(r.GitDir, "quickcommit", "favorites.json")); err != nil {
		t.Fatal(err)
	}
	if s := sh(t, r.Root, "git", "status", "--porcelain"); s != "" {
		t.Fatalf("working tree touched: %q", s)
	}
}

// ---- operations -----------------------------------------------------------

func TestCheckoutRevision(t *testing.T) {
	r := newRepo(t)
	first := lgCommit(t, r, "a.txt", "1\n", "one")
	lgCommit(t, r, "a.txt", "2\n", "two")
	write(t, r, "a.txt", "local\n")
	err := r.CheckoutRevision(ctx, first)
	if err == nil || !strings.Contains(err.Error(), "would overwrite local changes in:\n  a.txt") {
		t.Fatalf("blocked checkout: %v", err)
	}
	sh(t, r.Root, "git", "checkout", "--", "a.txt")
	if err := r.CheckoutRevision(ctx, first[:8]); err != nil {
		t.Fatal(err)
	}
	if lgHead(t, r) != first || r.Branch(ctx) == "main" {
		t.Fatalf("not detached at %s: %s", first, r.Branch(ctx))
	}
}

func TestCreateBranchAndTag(t *testing.T) {
	r := newRepo(t)
	first := lgCommit(t, r, "a.txt", "1\n", "one")
	lgCommit(t, r, "a.txt", "2\n", "two")
	if err := r.CreateBranchAt(ctx, "fix", first, false); err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "fix")); got != first || r.Branch(ctx) != "main" {
		t.Fatalf("branch at %s, on %s", got, r.Branch(ctx))
	}
	if err := r.CreateBranchAt(ctx, "fix", first, false); err == nil {
		t.Fatal("duplicate branch accepted")
	}
	if err := r.CreateBranchAt(ctx, "bad..name", first, false); err == nil {
		t.Fatal("bad name accepted")
	}
	if err := r.CreateBranchAt(ctx, "fix2", first, true); err != nil || r.Branch(ctx) != "fix2" {
		t.Fatalf("checkout new branch: %v %s", err, r.Branch(ctx))
	}
	if err := r.CreateTagAt(ctx, "v1", first, ""); err != nil {
		t.Fatal(err)
	}
	if err := r.CreateTagAt(ctx, "v2", "main", "release two"); err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(sh(t, r.Root, "git", "cat-file", "-t", "v2")); got != "tag" {
		t.Fatalf("v2 is a %s", got)
	}
	if got := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "v1")); got != first {
		t.Fatal("v1 misplaced")
	}
	if err := r.CreateTagAt(ctx, "v1", first, ""); err == nil {
		t.Fatal("duplicate tag accepted")
	}
}

func TestCherryPickAndRevert(t *testing.T) {
	r := newRepo(t)
	base := lgCommit(t, r, "a.txt", "1\n", "base")
	sh(t, r.Root, "git", "switch", "-q", "-c", "feature")
	f1 := lgCommit(t, r, "f1.txt", "x\n", "f1")
	f2 := lgCommit(t, r, "f2.txt", "y\n", "f2")
	sh(t, r.Root, "git", "switch", "-q", "main")

	// Log order (newest first) is applied oldest first.
	o, err := r.CherryPick(ctx, []string{f2, f1}, nil)
	if err != nil || o.Stopped {
		t.Fatalf("pick: %+v %v", o, err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"f2", "f1", "base"}) {
		t.Fatalf("after pick: %v", got)
	}

	// Revert both, newest first.
	o, err = r.RevertCommits(ctx, []string{lgHead(t, r), strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD~1"))}, nil)
	if err != nil || o.Stopped {
		t.Fatalf("revert: %+v %v", o, err)
	}
	if _, err := os.Stat(filepath.Join(r.Root, "f1.txt")); !os.IsNotExist(err) {
		t.Fatal("f1.txt still there after revert")
	}

	// A conflicting pick stops and leaves the cherry-pick in progress.
	sh(t, r.Root, "git", "switch", "-q", "-c", "conflict", base)
	c := lgCommit(t, r, "a.txt", "theirs\n", "theirs")
	sh(t, r.Root, "git", "switch", "-q", "main")
	lgCommit(t, r, "a.txt", "ours\n", "ours")
	o, err = r.CherryPick(ctx, []string{c}, nil)
	if err != nil || !o.Stopped || !o.Conflict || o.State != StateCherryPicking {
		t.Fatalf("conflict pick: %+v %v", o, err)
	}
	if _, err := r.CherryPick(ctx, []string{c}, nil); err == nil || !strings.Contains(err.Error(), "cherry-pick is in progress") {
		t.Fatalf("second pick during a pick: %v", err)
	}
	sh(t, r.Root, "git", "cherry-pick", "--abort")

	// Local changes in the way: a clear error, nothing started.
	write(t, r, "a.txt", "dirty\n")
	if _, err := r.CherryPick(ctx, []string{c}, nil); err == nil || !strings.Contains(err.Error(), "local changes") || r.State() != StateClean {
		t.Fatalf("dirty pick: %v", err)
	}
}

func TestCherryPickMerge(t *testing.T) {
	r := newRepo(t)
	base := lgCommit(t, r, "a.txt", "1\n", "base")
	sh(t, r.Root, "git", "switch", "-q", "-c", "side")
	lgCommit(t, r, "s.txt", "s\n", "side")
	sh(t, r.Root, "git", "switch", "-q", "main")
	lgCommit(t, r, "m.txt", "m\n", "main work")
	sh(t, r.Root, "git", "merge", "-q", "--no-ff", "-m", "merge side", "side")
	merge := lgHead(t, r)
	sh(t, r.Root, "git", "switch", "-q", "-c", "target", base)
	if o, err := r.CherryPick(ctx, []string{merge}, nil); err != nil || o.Stopped {
		t.Fatalf("pick merge: %+v %v", o, err)
	}
	if _, err := os.Stat(filepath.Join(r.Root, "s.txt")); err != nil {
		t.Fatal("merge's changes not picked")
	}
}

func TestResetModes(t *testing.T) {
	r := newRepo(t)
	first := lgCommit(t, r, "a.txt", "1\n", "one")
	second := lgCommit(t, r, "a.txt", "2\n", "two")

	if err := r.ResetTo(ctx, first, ResetSoft); err != nil {
		t.Fatal(err)
	}
	if lgHead(t, r) != first || strings.TrimSpace(sh(t, r.Root, "git", "diff", "--cached", "--name-only")) != "a.txt" {
		t.Fatal("soft reset should keep the change staged")
	}
	sh(t, r.Root, "git", "reset", "-q", "--hard", second)

	if err := r.ResetTo(ctx, first, ResetMixed); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(sh(t, r.Root, "git", "diff", "--cached", "--name-only")) != "" || strings.TrimSpace(sh(t, r.Root, "git", "diff", "--name-only")) != "a.txt" {
		t.Fatal("mixed reset should keep the change unstaged")
	}
	sh(t, r.Root, "git", "reset", "-q", "--hard", second)

	write(t, r, "b.txt", "untracked survives\n")
	write(t, r, "a.txt", "local\n")
	if err := r.ResetTo(ctx, first, ResetKeep); err == nil || !strings.Contains(err.Error(), "local changes") {
		t.Fatalf("keep with conflicting changes: %v", err)
	}
	if lgHead(t, r) != second {
		t.Fatal("failed keep reset moved HEAD")
	}
	if err := r.ResetTo(ctx, first, ResetHard); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(r.Root, "a.txt")); string(b) != "1\n" || lgHead(t, r) != first {
		t.Fatalf("hard reset: %q", b)
	}
	sh(t, r.Root, "git", "reset", "-q", "--hard", second)
	write(t, r, "c.txt", "new\n")
	if err := r.ResetTo(ctx, first, ResetKeep); err != nil || lgHead(t, r) != first {
		t.Fatalf("keep: %v", err)
	}
	if err := r.ResetTo(ctx, first, "weird"); err == nil {
		t.Fatal("bad mode accepted")
	}
}

// ---- rebase ---------------------------------------------------------------

func lgLinear(t *testing.T, r *Repo, n int) []string {
	t.Helper()
	var hs []string
	for i := 1; i <= n; i++ {
		hs = append(hs, lgCommit(t, r, fmt.Sprintf("f%d.txt", i), fmt.Sprintf("%d\n", i), fmt.Sprintf("c%d", i)))
	}
	return hs
}

func TestRebasePlan(t *testing.T) {
	r := newRepo(t)
	hs := lgLinear(t, r, 4)
	plan, err := r.RebasePlanFrom(ctx, hs[1])
	if err != nil {
		t.Fatal(err)
	}
	if plan.Base != hs[1] || plan.Head != hs[3] || plan.Branch != "main" || len(plan.Entries) != 3 || plan.Entries[0].Subject != "c2" || plan.Entries[2].Hash != hs[3] || plan.Entries[0].Action != RebasePick {
		t.Fatalf("plan %+v", plan)
	}
	if plan, err := r.RebasePlanFrom(ctx, hs[0]); err != nil || len(plan.Entries) != 4 {
		t.Fatalf("plan from root: %+v %v", plan, err)
	}
	sh(t, r.Root, "git", "switch", "-q", "-c", "other", hs[0])
	lgCommit(t, r, "o.txt", "o\n", "other")
	if _, err := r.RebasePlanFrom(ctx, hs[2]); err == nil || !strings.Contains(err.Error(), "not on the current branch") {
		t.Fatalf("plan off branch: %v", err)
	}
	sh(t, r.Root, "git", "merge", "-q", "--no-ff", "-m", "merge main", "main")
	if _, err := r.RebasePlanFrom(ctx, hs[0]); err == nil || !strings.Contains(err.Error(), "merge") {
		t.Fatalf("plan across merge: %v", err)
	}
}

func TestInteractiveRebaseActions(t *testing.T) {
	r := newRepo(t)
	hs := lgLinear(t, r, 5) // c1..c5
	plan, err := r.RebasePlanFrom(ctx, hs[1])
	if err != nil {
		t.Fatal(err)
	}
	e := plan.Entries // c2 c3 c4 c5
	e[0].Action, e[0].Message = RebaseReword, "c2 reworded\n\n# not a comment\nbody"
	e[1].Action = RebaseDrop
	e[2], e[3] = e[3], e[2] // c5 before c4
	e[3].Action, e[3].Message = RebaseSquash, "c5+c4 squashed"
	write(t, r, "dirty.txt", "untracked stays\n")
	write(t, r, "f1.txt", "local edit survives (autostash)\n")
	o, err := r.InteractiveRebase(ctx, plan.Base, plan.Head, e, nil)
	if err != nil || o.Stopped {
		t.Fatalf("rebase: %+v %v", o, err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"c5+c4 squashed", "c2 reworded", "c1"}) {
		t.Fatalf("history: %v", got)
	}
	if msg := strings.TrimSpace(sh(t, r.Root, "git", "log", "-1", "--format=%B", "HEAD~1")); msg != "c2 reworded\n\n# not a comment\nbody" {
		t.Fatalf("reword message: %q", msg)
	}
	files := headFiles(t, r)
	if _, ok := files["f3.txt"]; ok || files["f4.txt"] != "4\n" || files["f5.txt"] != "5\n" {
		t.Fatalf("tree: %v", files)
	}
	if b, _ := os.ReadFile(filepath.Join(r.Root, "f1.txt")); string(b) != "local edit survives (autostash)\n" {
		t.Fatalf("local change lost: %q", b)
	}
	if r.Branch(ctx) != "main" {
		t.Fatalf("branch %s", r.Branch(ctx))
	}
	if s := sh(t, r.Root, "git", "status", "--porcelain", "--untracked-files=all"); strings.Contains(s, "quickcommit") {
		t.Fatalf("rebase files in the working tree: %s", s)
	}
}

func TestInteractiveRebaseValidation(t *testing.T) {
	r := newRepo(t)
	hs := lgLinear(t, r, 3)
	plan, _ := r.RebasePlanFrom(ctx, hs[1])
	bad := slices.Clone(plan.Entries)
	bad[0].Action = RebaseFixup
	if _, err := r.InteractiveRebase(ctx, plan.Base, plan.Head, bad, nil); err == nil {
		t.Fatal("fixup as first commit accepted")
	}
	if _, err := r.InteractiveRebase(ctx, plan.Base, plan.Head, plan.Entries[:1], nil); err == nil {
		t.Fatal("missing commit accepted")
	}
	bad = slices.Clone(plan.Entries)
	bad[1].Action = RebaseReword
	bad[1].Message = " "
	if _, err := r.InteractiveRebase(ctx, plan.Base, plan.Head, bad, nil); err == nil {
		t.Fatal("empty reword accepted")
	}
	lgCommit(t, r, "x.txt", "x\n", "moved on")
	if _, err := r.InteractiveRebase(ctx, plan.Base, plan.Head, plan.Entries, nil); err == nil || !strings.Contains(err.Error(), "changed") {
		t.Fatalf("stale plan: %v", err)
	}
	if got := lgSubjects(t, r, "HEAD"); len(got) != 4 {
		t.Fatalf("history touched: %v", got)
	}
}

func TestInteractiveRebaseStopsAtEditAndConflict(t *testing.T) {
	r := newRepo(t)
	hs := lgLinear(t, r, 3)
	plan, _ := r.RebasePlanFrom(ctx, hs[1])
	plan.Entries[0].Action = RebaseEdit
	o, err := r.InteractiveRebase(ctx, plan.Base, plan.Head, plan.Entries, nil)
	if err != nil || !o.Stopped || o.Conflict || o.State != StateRebasing {
		t.Fatalf("edit stop: %+v %v", o, err)
	}
	sh(t, r.Root, "git", "rebase", "--continue")
	if r.State() != StateClean || len(lgSubjects(t, r, "HEAD")) != 3 {
		t.Fatal("continue after edit")
	}

	// Swapping two commits that change the same line conflicts.
	r2 := newRepo(t)
	lgCommit(t, r2, "a.txt", "0\n", "zero")
	a := lgCommit(t, r2, "a.txt", "1\n", "one")
	lgCommit(t, r2, "a.txt", "2\n", "two")
	plan, _ = r2.RebasePlanFrom(ctx, a)
	plan.Entries[0], plan.Entries[1] = plan.Entries[1], plan.Entries[0]
	o, err = r2.InteractiveRebase(ctx, plan.Base, plan.Head, plan.Entries, nil)
	if err != nil || !o.Stopped || !o.Conflict {
		t.Fatalf("conflict stop: %+v %v", o, err)
	}
	if _, err := r2.RebasePlanFrom(ctx, a); err == nil {
		t.Fatal("planning during a rebase accepted")
	}
	sh(t, r2.Root, "git", "rebase", "--abort")
}

func TestEditMessageSquashDrop(t *testing.T) {
	r := newRepo(t)
	hs := lgLinear(t, r, 4)

	// HEAD: amend without the staged changes.
	write(t, r, "staged.txt", "s\n")
	sh(t, r.Root, "git", "add", "staged.txt")
	if _, err := r.EditCommitMessage(ctx, hs[3], "c4 renamed", nil); err != nil {
		t.Fatal(err)
	}
	if got := lgSubjects(t, r, "HEAD"); got[0] != "c4 renamed" {
		t.Fatalf("amend: %v", got)
	}
	if _, ok := headFiles(t, r)["staged.txt"]; ok {
		t.Fatal("staged change was included in the amend")
	}
	if s := sh(t, r.Root, "git", "diff", "--cached", "--name-only"); strings.TrimSpace(s) != "staged.txt" {
		t.Fatalf("index changed: %q", s)
	}
	sh(t, r.Root, "git", "reset", "-q", "staged.txt")
	os.Remove(filepath.Join(r.Root, "staged.txt"))

	// Older commit: a reword rebase.
	if o, err := r.EditCommitMessage(ctx, hs[1], "c2 renamed", nil); err != nil || o.Stopped {
		t.Fatalf("reword: %+v %v", o, err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"c4 renamed", "c3", "c2 renamed", "c1"}) {
		t.Fatalf("reword: %v", got)
	}

	// Squash c4 (HEAD) and c2 into c2, with a new message: c4 moves up behind c2.
	head := lgHead(t, r)
	c2 := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD~2"))
	if o, err := r.SquashCommits(ctx, []string{head, c2}, "c2 and c4", nil); err != nil || o.Stopped {
		t.Fatalf("squash: %+v %v", o, err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"c3", "c2 and c4", "c1"}) {
		t.Fatalf("squash: %v", got)
	}
	if files := strings.Fields(sh(t, r.Root, "git", "show", "--name-only", "--format=", "HEAD~1")); !slices.Equal(files, []string{"f2.txt", "f4.txt"}) {
		t.Fatalf("squashed files: %v", files)
	}

	// Fixup: HEAD into its parent, keeping the parent's message.
	head = lgHead(t, r)
	parent := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD~1"))
	if _, err := r.SquashCommits(ctx, []string{parent, head}, "", nil); err != nil {
		t.Fatal(err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"c2 and c4", "c1"}) {
		t.Fatalf("fixup: %v", got)
	}

	// Drop.
	lgCommit(t, r, "f5.txt", "5\n", "c5")
	c := strings.TrimSpace(sh(t, r.Root, "git", "rev-parse", "HEAD~1"))
	if _, err := r.DropCommits(ctx, []string{c}, nil); err != nil {
		t.Fatal(err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"c5", "c1"}) {
		t.Fatalf("drop: %v", got)
	}
	if _, ok := headFiles(t, r)["f2.txt"]; ok {
		t.Fatal("dropped commit's file still there")
	}
	// Drop the root commit too.
	if _, err := r.DropCommits(ctx, []string{hs[0]}, nil); err != nil {
		t.Fatal(err)
	}
	if got := lgSubjects(t, r, "HEAD"); !slices.Equal(got, []string{"c5"}) {
		t.Fatalf("drop root: %v", got)
	}
	if _, err := r.SquashCommits(ctx, []string{lgHead(t, r)}, "", nil); err == nil {
		t.Fatal("squash of one commit accepted")
	}
}
