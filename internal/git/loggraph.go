package git

// Commit graph lanes for the Log.
//
// The commits of a query come in topological order (children before
// parents). Each row's drawing is computed from a list of "slots": open
// lines waiting for a commit further down. A commit takes the first slot
// waiting for it (or a new one), its first parent continues that slot, and
// further parents get their own slots. Freed slots are removed, so lines
// shift left in the bottom half of the row where a branch ends.
//
// The walk is sequential but cheap; instead of keeping every row we keep a
// checkpoint of the slots every graphCheckpoint rows and recompute a page
// from the checkpoint before it. That keeps 100k-commit histories small in
// memory.

// Edge kinds, in row-local coordinates: the top of the row, the node in the
// middle, the bottom of the row.
const (
	EdgePass = 0 // from lane From at the top to lane To at the bottom (a line passing by)
	EdgeIn   = 1 // from lane From at the top into the node
	EdgeOut  = 2 // from the node down to lane To at the bottom
)

// GraphEdge is one line segment drawn in a row.
type GraphEdge struct {
	Kind  int `json:"kind"` // EdgePass, EdgeIn or EdgeOut
	From  int `json:"from"` // lane at the top (EdgePass, EdgeIn) or the node's lane (EdgeOut)
	To    int `json:"to"`   // lane at the bottom (EdgePass, EdgeOut) or the node's lane (EdgeIn)
	Color int `json:"color"`
}

// GraphRow is the drawing of one commit row.
type GraphRow struct {
	Lane  int         `json:"lane"`  // column of the commit's node
	Color int         `json:"color"` // colour index of the node (the lane's colour)
	Width int         `json:"width"` // number of lanes used in this row
	Edges []GraphEdge `json:"edges"`
}

const graphCheckpoint = 256

type graphSlot struct {
	target int32 // row index of the commit this line goes to
	color  int32
}

type graphState struct {
	slots     []graphSlot
	nextColor int32
}

func (s graphState) clone() graphState {
	return graphState{slots: append([]graphSlot(nil), s.slots...), nextColor: s.nextColor}
}

// graph holds the parent links of a query (as row indexes) and the
// checkpoints of the lane walk.
type graph struct {
	parents     [][]int32 // per row: rows of its parents that are in the query
	checkpoints []graphState
	maxWidth    int
}

func newGraph(parents [][]int32) *graph {
	g := &graph{parents: parents}
	st := graphState{}
	for i := range parents {
		if i%graphCheckpoint == 0 {
			g.checkpoints = append(g.checkpoints, st.clone())
		}
		row := g.step(&st, int32(i), false)
		if row.Width > g.maxWidth {
			g.maxWidth = row.Width
		}
	}
	return g
}

// rows returns the drawing of rows [from, to).
func (g *graph) rows(from, to int) []GraphRow {
	if from < 0 {
		from = 0
	}
	if to > len(g.parents) {
		to = len(g.parents)
	}
	if from >= to {
		return []GraphRow{}
	}
	cp := from / graphCheckpoint
	st := g.checkpoints[cp].clone()
	out := make([]GraphRow, 0, to-from)
	for i := cp * graphCheckpoint; i < to; i++ {
		row := g.step(&st, int32(i), i >= from)
		if i >= from {
			out = append(out, row)
		}
	}
	return out
}

// step draws row i and advances the slots past it. With draw false it only
// computes the width.
func (g *graph) step(st *graphState, i int32, draw bool) GraphRow {
	before := st.slots
	lane := -1
	for j, s := range before {
		if s.target == i {
			lane = j
			break
		}
	}
	slots := append([]graphSlot(nil), before...)
	if lane < 0 {
		lane = len(slots)
		slots = append(slots, graphSlot{target: i, color: st.nextColor})
		st.nextColor++
	}
	row := GraphRow{Lane: lane, Color: int(slots[lane].color)}

	// Every slot waiting for this commit ends here; the node's own slot is
	// reused for the first parent.
	removed := make([]bool, len(slots))
	for j := range slots {
		if j != lane && slots[j].target == i {
			removed[j] = true
		}
	}

	type out struct{ slot, color int }
	var outs []out
	parents := g.parents[i]
	if len(parents) == 0 {
		removed[lane] = true
	} else {
		// First parent: join a line already waiting for it, else continue ours.
		p0 := parents[0]
		joined := -1
		for j := range slots {
			if j != lane && !removed[j] && slots[j].target == p0 {
				joined = j
				break
			}
		}
		if joined >= 0 {
			removed[lane] = true
			outs = append(outs, out{joined, int(slots[lane].color)}) // drawn in this branch's colour
		} else {
			slots[lane].target = p0
			outs = append(outs, out{lane, int(slots[lane].color)})
		}
		for _, p := range parents[1:] {
			found := -1
			for j := range slots {
				if !removed[j] && slots[j].target == p {
					found = j
					break
				}
			}
			if found < 0 {
				// A new line for this parent, reusing a freed slot right of the node if any.
				for j := lane + 1; j < len(slots); j++ {
					if removed[j] {
						found = j
						removed[j] = false
						slots[j] = graphSlot{target: p, color: st.nextColor}
						break
					}
				}
				if found < 0 {
					found = len(slots)
					slots = append(slots, graphSlot{target: p, color: st.nextColor})
					removed = append(removed, false)
				}
				st.nextColor++
			}
			outs = append(outs, out{found, int(slots[found].color)})
		}
	}

	// Compact: freed slots disappear, the lines right of them move left.
	newPos := make([]int, len(slots))
	next := make([]graphSlot, 0, len(slots))
	for j, s := range slots {
		if removed[j] {
			newPos[j] = -1
			continue
		}
		newPos[j] = len(next)
		next = append(next, s)
	}
	st.slots = next

	row.Width = len(before)
	if lane+1 > row.Width {
		row.Width = lane + 1
	}
	if len(next) > row.Width {
		row.Width = len(next)
	}
	if !draw {
		return row
	}
	row.Edges = make([]GraphEdge, 0, len(before)+len(outs))
	for j, s := range before {
		if s.target == i {
			row.Edges = append(row.Edges, GraphEdge{Kind: EdgeIn, From: j, To: lane, Color: int(s.color)})
		} else {
			row.Edges = append(row.Edges, GraphEdge{Kind: EdgePass, From: j, To: newPos[j], Color: int(s.color)})
		}
	}
	for _, o := range outs {
		row.Edges = append(row.Edges, GraphEdge{Kind: EdgeOut, From: lane, To: newPos[o.slot], Color: o.color})
	}
	return row
}
