package git

// Commit graph of the Log, drawn the way the IntelliJ (GoLand) VCS Log draws
// it.
//
// Layout. Every commit gets a "layout index": the heads (commits without
// children, and commits with branches) are walked in branch order, depth
// first along first parents, and each walk hands out a new index whenever it
// reaches a commit whose parents are all done. A first-parent chain therefore
// shares one index, and branches merged later get higher ones. In each row the
// node and the edges passing by are sorted by layout index; an element's
// position in that order is its column. Edges are straight lines from the
// centre of one row to the centre of the next, so a line that changes column
// does it diagonally across one row.
//
// Long edges (30 rows or more) are drawn only next to their ends, cut with an
// arrow; clicking the arrow jumps to the other end.
//
// Colours: the first-parent chain of a head takes the colour of the head's
// branch name; other chains take the colour of their layout index. Edges take
// the colour of the end with the higher layout index (the branch side).
//
// Collapsing. Hovering a node or an edge highlights the linear fragment around
// it (a run of commits between forks, merges and branch heads); clicking
// collapses it into a dotted edge, hiding its commits. Clicking the dotted
// edge, or a node at its end, expands it again.
//
// Rows are computed per page: the edges crossing every graphCheckpoint-th row
// are kept, and a page sweeps from the checkpoint before it.

import (
	"slices"
	"sort"
	"strings"
)

const (
	graphCheckpoint   = 256
	graphLongEdge     = 30  // edges this long are cut with arrows
	graphLongEdgePart = 1   // rows drawn at each end of a cut edge
	fragmentMaxSize   = 10  // nodes in one short fragment
	fragmentSearch    = 10  // rows to walk up looking for a fragment
	fragmentHoverMax  = 500 // rows highlighted around the hovered element
)

// GraphEdge is the half of a line drawn in one row: from an element of this
// row (Pos) toward the row above or below (To). Arrow edges are a short stub
// ending in an arrowhead, where a long edge is cut.
type GraphEdge struct {
	Pos     int   `json:"pos"`     // column in this row
	To      int   `json:"to"`      // column in the row above (Up) or below; Pos for an arrow
	Up      bool  `json:"up"`      // toward the row above
	Arrow   bool  `json:"arrow"`   // a cut long edge: a stub with an arrowhead
	Dotted  bool  `json:"dotted"`  // a collapsed fragment
	Color   int32 `json:"color"`   // colour id
	UpRow   int   `json:"upRow"`   // row of the edge's upper end
	DownRow int   `json:"downRow"` // row of the edge's lower end
}

// GraphRow is the drawing of one commit row.
type GraphRow struct {
	Pos   int         `json:"pos"`   // column of the commit's node
	Color int32       `json:"color"` // colour id of the node; 0 is the text colour
	Width int         `json:"width"` // columns used by the row
	Edges []GraphEdge `json:"edges"`
}

// graphRef describes the branch or tag a head commit is ordered and coloured by.
type graphRef struct {
	name   string
	rank   int  // lower first, see refRank
	branch bool // a local or remote branch (or a detached HEAD): never hidden in a fragment
}

// permGraph is the full graph of a query, independent of collapsing.
type permGraph struct {
	parents  [][]int32
	children [][]int32
	layout   []int32
	color    []int32
	pinned   []bool
}

func newPermGraph(parents [][]int32, refs map[int32]graphRef) *permGraph {
	n := len(parents)
	p := &permGraph{parents: parents, children: make([][]int32, n), layout: make([]int32, n), color: make([]int32, n), pinned: make([]bool, n)}
	for i, ps := range parents {
		for _, c := range ps {
			p.children[c] = append(p.children[c], int32(i))
		}
	}
	for i, r := range refs {
		if r.branch {
			p.pinned[i] = true
		}
	}

	// Heads in branch order: graph heads plus commits with refs.
	var heads []int32
	for i := range parents {
		if _, ok := refs[int32(i)]; ok || len(p.children[i]) == 0 {
			heads = append(heads, int32(i))
		}
	}
	rank := func(i int32) (int, string) {
		if r, ok := refs[i]; ok {
			return r.rank, r.name
		}
		return refRankNone, ""
	}
	sort.SliceStable(heads, func(a, b int) bool {
		ra, na := rank(heads[a])
		rb, nb := rank(heads[b])
		if ra != rb {
			return ra < rb
		}
		if na != nb {
			return na < nb
		}
		return heads[a] < heads[b]
	})

	// Depth-first walks, as GraphLayoutBuilder.
	type head struct{ node, layout int32 }
	var important []head
	cur := int32(1)
	var stack []int32
	for _, h := range heads {
		if p.layout[h] != 0 {
			continue
		}
		important = append(important, head{h, cur})
		stack = append(stack[:0], h)
		for len(stack) > 0 {
			node := stack[len(stack)-1]
			first := p.layout[node] == 0
			if first {
				p.layout[node] = cur
			}
			next := int32(-1)
			for _, c := range parents[node] {
				if p.layout[c] == 0 {
					next = c
					break
				}
			}
			if next < 0 {
				if first {
					cur++
				}
				stack = stack[:len(stack)-1]
				continue
			}
			stack = append(stack, next)
		}
	}

	// Colours, as GraphColorGetterByHead + GraphColorManagerImpl.
	for i := range p.color {
		li := p.layout[i]
		k := sort.Search(len(important), func(k int) bool { return important[k].layout > li }) - 1
		if k >= 0 && important[k].layout == li {
			if r, ok := refs[important[k].node]; ok {
				p.color[i] = javaHash(r.name)
			}
			continue
		}
		p.color[i] = li
	}
	return p
}

// javaHash is Java's String.hashCode, so branches get IntelliJ's colours.
func javaHash(s string) int32 {
	var h int32
	for _, c := range s {
		if c >= 0x10000 {
			c -= 0x10000
			h = 31*h + (0xD800 + (c >> 10))
			h = 31*h + (0xDC00 + (c & 0x3FF))
			continue
		}
		h = 31*h + c
	}
	return h
}

// Ref ranks for head order, as GitRefManager's GitBranchLayoutComparator:
// the remote main branch first, then other remote branches, the local main
// branch, other local branches, tags, a detached HEAD, commits without refs.
// Walking remote branches first gives the pushed part of a branch the remote
// branch's colour, and its unpushed commits the local branch's. A commit with
// several refs is coloured by the one ranked first (origin/main over main).
const (
	refRankRemoteMain = iota
	refRankRemote
	refRankMain
	refRankLocal
	refRankTag
	refRankHead
	refRankNone
)

// refRank ranks a full ref name ("refs/heads/main") and returns its short name.
func refRank(full string) (rank int, name string, ok bool) {
	switch {
	case strings.HasPrefix(full, "refs/heads/"):
		name = strings.TrimPrefix(full, "refs/heads/")
		if name == "main" || name == "master" {
			return refRankMain, name, true
		}
		return refRankLocal, name, true
	case strings.HasPrefix(full, "refs/remotes/"):
		name = strings.TrimPrefix(full, "refs/remotes/")
		if strings.HasSuffix(name, "/HEAD") {
			return 0, "", false
		}
		if strings.HasSuffix(name, "/main") || strings.HasSuffix(name, "/master") {
			return refRankRemoteMain, name, true
		}
		return refRankRemote, name, true
	case strings.HasPrefix(full, "refs/tags/"):
		return refRankTag, strings.TrimPrefix(full, "refs/tags/"), true
	}
	return 0, "", false
}

// ---- the visible graph ---------------------------------------------------

// vedge is an edge of the visible graph, in visible rows.
type vedge struct {
	up, down int32
	dotted   bool
}

// graphView is the graph with collapsed fragments hidden.
type graphView struct {
	perm   *permGraph
	hidden []bool     // by full row
	dotted [][2]int32 // collapsed fragments, full rows (up, down)
	rows   []int32    // visible row -> full row
	vis    []int32    // full row -> visible row, -1 when hidden
	down   [][]vedge  // per visible row: edges to rows below
	up     [][]vedge  // per visible row: edges from rows above
	cps    [][]vedge  // edges crossing row k*graphCheckpoint
	width  int        // widest row
}

func newGraphView(perm *permGraph, hidden []bool, dotted [][2]int32) *graphView {
	n := len(perm.parents)
	if hidden == nil {
		hidden = make([]bool, n)
	}
	v := &graphView{perm: perm, hidden: hidden, dotted: dotted, vis: make([]int32, n)}
	for i := range n {
		if hidden[i] {
			v.vis[i] = -1
			continue
		}
		v.vis[i] = int32(len(v.rows))
		v.rows = append(v.rows, int32(i))
	}
	m := len(v.rows)
	v.down = make([][]vedge, m)
	v.up = make([][]vedge, m)
	add := func(e vedge) {
		v.down[e.up] = append(v.down[e.up], e)
		v.up[e.down] = append(v.up[e.down], e)
	}
	for r, full := range v.rows {
		for _, p := range perm.parents[full] {
			if d := v.vis[p]; d >= 0 {
				add(vedge{int32(r), d, false})
			}
		}
	}
	for _, d := range dotted {
		if u, w := v.vis[d[0]], v.vis[d[1]]; u >= 0 && w >= 0 {
			add(vedge{u, w, true})
		}
	}

	// Checkpoints and the widest row: each row shows its node, the short
	// edges crossing it and the long ones next to their ends.
	v.cps = make([][]vedge, (m+graphCheckpoint-1)/graphCheckpoint)
	widths := make([]int, m+1)
	for r := range v.down {
		for _, e := range v.down[r] {
			u, d := int(e.up), int(e.down)
			if d-u < 2 {
				continue
			}
			for c := (u/graphCheckpoint + 1) * graphCheckpoint; c < d; c += graphCheckpoint {
				v.cps[c/graphCheckpoint] = append(v.cps[c/graphCheckpoint], e)
			}
			if d-u < graphLongEdge {
				widths[u+1]++
				widths[d]--
			} else {
				widths[u+1]++
				widths[u+2]--
				widths[d-1]++
				widths[d]--
			}
		}
	}
	run := 0
	for r := range m {
		run += widths[r]
		v.width = max(v.width, run+1)
	}
	return v
}

func (v *graphView) layoutOf(r int32) int32 { return v.perm.layout[v.rows[r]] }

// edgeVisible says whether e is drawn in row r (u < r < d).
func edgeVisible(e vedge, r int32) bool {
	return e.down-e.up < graphLongEdge || min(r-e.up, e.down-r) <= graphLongEdgePart
}

// arrowAt says whether a cut edge ends with an arrow in row r: 1 down, -1 up.
func arrowAt(e vedge, r int32) int {
	if e.down-e.up < graphLongEdge {
		return 0
	}
	if r-e.up == graphLongEdgePart {
		return 1
	}
	if e.down-r == graphLongEdgePart {
		return -1
	}
	return 0
}

func (v *graphView) edgeColor(e vedge) int32 {
	if v.layoutOf(e.up) >= v.layoutOf(e.down) {
		return v.perm.color[v.rows[e.up]]
	}
	return v.perm.color[v.rows[e.down]]
}

// elem is a node (edge.up == edge.down == node, node true) or an edge in a row.
type elem struct {
	e    vedge
	node bool
}

// compare orders the elements of a row, as GraphElementComparatorByLayoutIndex.
func (v *graphView) compare(a, b elem) int {
	switch {
	case !a.node && !b.node:
		if a.e.up == b.e.up {
			if a.e.down < b.e.down {
				return -v.compareEdgeNode(b.e, a.e.down)
			}
			if a.e.down == b.e.down && a.e.dotted != b.e.dotted {
				if a.e.dotted {
					return 1
				}
				return -1
			}
			return v.compareEdgeNode(a.e, b.e.down)
		}
		if a.e.up < b.e.up {
			return v.compareEdgeNode(a.e, b.e.up)
		}
		return -v.compareEdgeNode(b.e, a.e.up)
	case !a.node:
		return v.compareEdgeNode(a.e, b.e.up)
	case !b.node:
		return -v.compareEdgeNode(b.e, a.e.up)
	}
	return 0
}

func (v *graphView) compareEdgeNode(e vedge, node int32) int {
	eli := max(v.layoutOf(e.up), v.layoutOf(e.down))
	if nli := v.layoutOf(node); eli != nli {
		return int(eli - nli)
	}
	return int(e.up - node)
}

// rowElems lists the sorted elements of row r, given the edges crossing it.
func (v *graphView) rowElems(r int32, crossing []vedge) []elem {
	out := make([]elem, 0, len(crossing)+1)
	out = append(out, elem{e: vedge{r, r, false}, node: true})
	for _, e := range crossing {
		if edgeVisible(e, r) {
			out = append(out, elem{e: e})
		}
	}
	slices.SortStableFunc(out, v.compare)
	return out
}

// sweep moves the crossing edges from row r to row r+1.
func (v *graphView) sweep(crossing []vedge, r int32) []vedge {
	out := crossing[:0]
	for _, e := range crossing {
		if e.down != r+1 {
			out = append(out, e)
		}
	}
	for _, e := range v.down[r] {
		if e.down > r+1 {
			out = append(out, e)
		}
	}
	return out
}

type rowPositions struct {
	node  int
	edges map[vedge]int
}

func positionsOf(elems []elem) rowPositions {
	p := rowPositions{edges: make(map[vedge]int, len(elems))}
	for i, el := range elems {
		if el.node {
			p.node = i
		} else {
			p.edges[el.e] = i
		}
	}
	return p
}

// rows returns the drawing of visible rows [from, to).
func (v *graphView) graphRows(from, to int) []GraphRow {
	from = max(from, 0)
	to = min(to, len(v.rows))
	if from >= to {
		return []GraphRow{}
	}
	start := max(from-1, 0)
	cp := start / graphCheckpoint
	crossing := append([]vedge(nil), v.cps[cp]...)
	for r := int32(cp * graphCheckpoint); r < int32(start); r++ {
		crossing = v.sweep(crossing, r)
	}
	// Sorted elements of rows start..to (one past the page for the lines going down).
	last := min(to, len(v.rows)-1)
	elems := make([][]elem, last-start+1)
	for r := start; r <= last; r++ {
		elems[r-start] = v.rowElems(int32(r), crossing)
		crossing = v.sweep(crossing, int32(r))
	}
	pos := make([]rowPositions, len(elems))
	for i := range elems {
		pos[i] = positionsOf(elems[i])
	}
	// The column of edge e in row r: the edge itself, or the node it ends at.
	column := func(r int32, e vedge) (int, bool) {
		if r < int32(start) || r > int32(last) {
			return 0, false
		}
		p := pos[r-int32(start)]
		if e.up == r || e.down == r {
			return p.node, true
		}
		c, ok := p.edges[e]
		return c, ok
	}

	out := make([]GraphRow, 0, to-from)
	for r := int32(from); r < int32(to); r++ {
		row := GraphRow{Color: v.perm.color[v.rows[r]]}
		els := elems[r-int32(start)]
		row.Width = len(els)
		edge := func(at int, e vedge) {
			base := GraphEdge{Pos: at, Dotted: e.dotted, Color: v.edgeColor(e), UpRow: int(e.up), DownRow: int(e.down)}
			arrow := 0
			if e.up != r && e.down != r {
				arrow = arrowAt(e, r)
			}
			if e.down != r {
				if to, ok := column(r+1, e); ok {
					g := base
					g.To = to
					row.Edges = append(row.Edges, g)
					row.Width = max(row.Width, to+1)
				} else if arrow == 1 {
					g := base
					g.To, g.Arrow = at, true
					row.Edges = append(row.Edges, g)
				}
			}
			if e.up != r {
				if to, ok := column(r-1, e); ok {
					g := base
					g.To, g.Up = to, true
					row.Edges = append(row.Edges, g)
					row.Width = max(row.Width, to+1)
				} else if arrow == -1 {
					g := base
					g.To, g.Up, g.Arrow = at, true, true
					row.Edges = append(row.Edges, g)
				}
			}
		}
		for i, el := range els {
			if el.node {
				row.Pos = i
				for _, e := range v.up[r] {
					edge(i, e)
				}
				for _, e := range v.down[r] {
					edge(i, e)
				}
				continue
			}
			edge(i, el.e)
		}
		if row.Edges == nil {
			row.Edges = []GraphEdge{}
		}
		out = append(out, row)
	}
	return out
}

// ---- fragments (LinearFragmentGenerator, FragmentGenerator) ----------------

func (v *graphView) upNodes(r int32) []int32 {
	out := make([]int32, 0, len(v.up[r]))
	for _, e := range v.up[r] {
		out = append(out, e.up)
	}
	return out
}

func (v *graphView) downNodes(r int32) []int32 {
	out := make([]int32, 0, len(v.down[r]))
	for _, e := range v.down[r] {
		out = append(out, e.down)
	}
	return out
}

func (v *graphView) pinned(r int32) bool { return v.perm.pinned[v.rows[r]] }

type fragment struct{ up, down int32 }

// shortFragment finds the node where every path from start meets again
// (going down, or up), within fragmentMaxSize nodes.
func (v *graphView) shortFragment(start int32, down bool) (fragment, bool) {
	next, prev := v.downNodes, v.upNodes
	if !down {
		next, prev = v.upNodes, v.downNodes
	}
	black := map[int32]bool{start: true}
	gray := map[int32]bool{}
	for _, n := range next(start) {
		gray[n] = true
	}
	end := int32(-1)
	for len(black) < fragmentMaxSize {
		cand := make([]int32, 0, len(gray))
		for g := range gray {
			cand = append(cand, g)
		}
		slices.Sort(cand)
		if !down {
			slices.Reverse(cand)
		}
		nb := int32(-1)
		for _, g := range cand {
			all := true
			for _, p := range prev(g) {
				if !black[p] {
					all = false
					break
				}
			}
			if all {
				nb = g
				break
			}
		}
		if nb < 0 {
			return fragment{}, false
		}
		if len(gray) == 1 {
			end = nb
			break
		}
		ng := next(nb)
		if len(ng) == 0 || v.pinned(nb) {
			return fragment{}, false
		}
		black[nb] = true
		delete(gray, nb)
		for _, n := range ng {
			gray[n] = true
		}
	}
	if end < 0 {
		return fragment{}, false
	}
	if down {
		return fragment{start, end}, true
	}
	return fragment{end, start}, true
}

// relativeFragment finds the short fragment containing a node (up == down)
// or an edge, starting at it or a few rows above.
func (v *graphView) relativeFragment(up, down int32) (fragment, bool) {
	for range fragmentSearch {
		if f, ok := v.shortFragment(up, true); ok && f.down >= down {
			return f, true
		}
		ups := v.upNodes(up)
		if len(ups) != 1 {
			break
		}
		up = ups[0]
	}
	return fragment{}, false
}

// longFragment extends a short fragment over the fragments next to it, up
// to forks, merges and branch heads.
func (v *graphView) longFragment(start fragment, bound int32) (fragment, bool) {
	maxDown := start.down
	for {
		f, ok := v.shortFragment(maxDown, true)
		if !ok || v.pinned(maxDown) {
			break
		}
		maxDown = f.down
		if maxDown-start.down > bound {
			break
		}
	}
	maxUp := start.up
	for {
		f, ok := v.shortFragment(maxUp, false)
		if !ok || v.pinned(maxUp) {
			break
		}
		maxUp = f.up
		if start.up-maxUp > bound {
			break
		}
	}
	if maxUp != start.up || maxDown != start.down {
		return fragment{maxUp, maxDown}, true
	}
	if len(v.down[start.up]) != 1 {
		return start, true
	}
	return fragment{}, false
}

// middleNodes lists the nodes on the paths from up to down (without the
// ends when strict), in the visible graph.
func (v *graphView) middleNodes(up, down int32, strict bool) []int32 {
	walk := func(start int32, next func(int32) []int32, stop func(int32) bool) map[int32]bool {
		seen := map[int32]bool{}
		stack := []int32{start}
		for len(stack) > 0 {
			n := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if seen[n] || stop(n) {
				continue
			}
			seen[n] = true
			stack = append(stack, next(n)...)
		}
		return seen
	}
	dw := walk(up, v.downNodes, func(n int32) bool { return n > down })
	uw := walk(down, v.upNodes, func(n int32) bool { return n < up })
	var out []int32
	for n := range dw {
		if uw[n] && (!strict || (n != up && n != down)) {
			out = append(out, n)
		}
	}
	slices.Sort(out)
	return out
}

// middle is middleNodes on the full graph (strict), in full rows.
func (p *permGraph) middle(up, down int32) []int32 {
	walk := func(start int32, next [][]int32, stop func(int32) bool) map[int32]bool {
		seen := map[int32]bool{}
		stack := []int32{start}
		for len(stack) > 0 {
			n := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if seen[n] || stop(n) {
				continue
			}
			seen[n] = true
			stack = append(stack, next[n]...)
		}
		return seen
	}
	dw := walk(up, p.parents, func(n int32) bool { return n > down })
	uw := walk(down, p.children, func(n int32) bool { return n < up })
	var out []int32
	for n := range dw {
		if uw[n] && n != up && n != down {
			out = append(out, n)
		}
	}
	slices.Sort(out)
	return out
}

// GraphTarget is the graph element under the mouse: a node (Down < 0) or an
// edge between two rows.
type GraphTarget struct {
	Up     int  `json:"up"`     // the node's row, or the edge's upper row
	Down   int  `json:"down"`   // the edge's lower row; -1 for a node
	Dotted bool `json:"dotted"` // the edge is a collapsed fragment
}

func (v *graphView) valid(t GraphTarget) bool {
	n := len(v.rows)
	if t.Up < 0 || t.Up >= n {
		return false
	}
	if t.Down < 0 {
		return true
	}
	if t.Down >= n {
		return false
	}
	return slices.Contains(v.down[t.Up], vedge{int32(t.Up), int32(t.Down), t.Dotted})
}

// dottedEdge is the collapsed fragment a target acts on: the target itself
// or one at the end of the node.
func (v *graphView) dottedEdge(t GraphTarget) (vedge, bool) {
	if t.Down >= 0 {
		return vedge{int32(t.Up), int32(t.Down), true}, t.Dotted
	}
	r := int32(t.Up)
	for _, e := range v.up[r] {
		if e.dotted {
			return e, true
		}
	}
	for _, e := range v.down[r] {
		if e.dotted {
			return e, true
		}
	}
	return vedge{}, false
}

func (v *graphView) targetFragment(t GraphTarget, bound int32) (fragment, bool) {
	up, down := int32(t.Up), int32(t.Up)
	if t.Down >= 0 {
		down = int32(t.Down)
	}
	f, ok := v.relativeFragment(up, down)
	if !ok {
		return fragment{}, false
	}
	return v.longFragment(f, bound)
}

// hover lists the rows highlighted for a target; empty when a click would do nothing.
func (v *graphView) hover(t GraphTarget) []int {
	if !v.valid(t) {
		return []int{}
	}
	if e, ok := v.dottedEdge(t); ok {
		return []int{int(e.up), int(e.down)}
	}
	f, ok := v.targetFragment(t, fragmentHoverMax)
	if !ok {
		return []int{}
	}
	nodes := v.middleNodes(f.up, f.down, false)
	out := make([]int, len(nodes))
	for i, n := range nodes {
		out[i] = int(n)
	}
	return out
}

// click expands or collapses the fragment of a target. It returns the new
// view, or nil when nothing changed, and the visible row of the fragment's
// upper end in the old view.
func (v *graphView) click(t GraphTarget) (*graphView, int) {
	if !v.valid(t) {
		return nil, -1
	}
	hidden := slices.Clone(v.hidden)
	if e, ok := v.dottedEdge(t); ok {
		up, down := v.rows[e.up], v.rows[e.down]
		for _, n := range v.perm.middle(up, down) {
			hidden[n] = false
		}
		dotted := slices.DeleteFunc(slices.Clone(v.dotted), func(d [2]int32) bool { return d == [2]int32{up, down} })
		return newGraphView(v.perm, hidden, dotted), int(e.up)
	}
	f, ok := v.targetFragment(t, 1<<30)
	if !ok {
		return nil, -1
	}
	middle := v.middleNodes(f.up, f.down, true)
	if len(middle) == 0 {
		return nil, -1
	}
	inside := map[int32]bool{}
	for _, n := range middle {
		inside[v.rows[n]] = true
		hidden[v.rows[n]] = true
	}
	dotted := slices.DeleteFunc(slices.Clone(v.dotted), func(d [2]int32) bool { return inside[d[0]] || inside[d[1]] })
	dotted = append(dotted, [2]int32{v.rows[f.up], v.rows[f.down]})
	return newGraphView(v.perm, hidden, dotted), int(f.up)
}
