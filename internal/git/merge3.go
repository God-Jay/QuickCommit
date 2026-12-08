package git

import "strings"

// ChunkKind says how the two sides of a three-way merge relate in one region.
type ChunkKind string

const (
	ChunkEqual    ChunkKind = "equal"    // nobody changed these base lines
	ChunkOurs     ChunkKind = "ours"     // only ours changed them
	ChunkTheirs   ChunkKind = "theirs"   // only theirs changed them
	ChunkBoth     ChunkKind = "both"     // both made the same change
	ChunkConflict ChunkKind = "conflict" // both changed them, differently
)

// MergeChunk is one region of a three-way merge, as half-open line ranges
// into the base, ours and theirs line slices. The chunks cover all three
// files in order: concatenating every chunk's base lines gives base back,
// and the same for ours and theirs.
type MergeChunk struct {
	Kind        ChunkKind `json:"kind"`
	BaseStart   int       `json:"baseStart"`
	BaseEnd     int       `json:"baseEnd"`
	OursStart   int       `json:"oursStart"`
	OursEnd     int       `json:"oursEnd"`
	TheirsStart int       `json:"theirsStart"`
	TheirsEnd   int       `json:"theirsEnd"`
}

// SplitLines splits text into lines that keep their "\n" (the last line may
// have none). An empty text has no lines. Joining the result gives text back.
func SplitLines(text string) []string {
	lines := []string{}
	for text != "" {
		i := strings.IndexByte(text, '\n')
		if i < 0 {
			lines = append(lines, text)
			break
		}
		lines = append(lines, text[:i+1])
		text = text[i+1:]
	}
	return lines
}

// Merge3 is a line-based diff3: it aligns ours and theirs with base and
// classifies every region. Conflicting regions are narrowed by moving lines
// both sides agree on at their edges (or, for pure insertions, anywhere)
// into ChunkBoth chunks, as git's zealous merge does.
func Merge3(base, ours, theirs []string) []MergeChunk {
	ids := map[string]int{}
	intern := func(lines []string) []int {
		out := make([]int, len(lines))
		for i, l := range lines {
			id, ok := ids[l]
			if !ok {
				id = len(ids)
				ids[l] = id
			}
			out[i] = id
		}
		return out
	}
	b, o, t := intern(base), intern(ours), intern(theirs)
	matchO := matchMap(b, o)
	matchT := matchMap(b, t)

	var chunks []MergeChunk
	add := func(c MergeChunk) {
		if c.BaseStart == c.BaseEnd && c.OursStart == c.OursEnd && c.TheirsStart == c.TheirsEnd {
			return
		}
		// Merge consecutive equal chunks.
		if n := len(chunks); n > 0 && c.Kind == ChunkEqual && chunks[n-1].Kind == ChunkEqual {
			chunks[n-1].BaseEnd, chunks[n-1].OursEnd, chunks[n-1].TheirsEnd = c.BaseEnd, c.OursEnd, c.TheirsEnd
			return
		}
		chunks = append(chunks, c)
	}

	i, j, k := 0, 0, 0
	for i < len(b) || j < len(o) || k < len(t) {
		// The next base line both sides kept (or the end of all three).
		next, mo, mt := len(b), len(o), len(t)
		for x := i; x < len(b); x++ {
			if matchO[x] >= 0 && matchT[x] >= 0 {
				next, mo, mt = x, matchO[x], matchT[x]
				break
			}
		}
		if next == i && mo == j && mt == k {
			add(MergeChunk{Kind: ChunkEqual, BaseStart: i, BaseEnd: i + 1, OursStart: j, OursEnd: j + 1, TheirsStart: k, TheirsEnd: k + 1})
			i, j, k = i+1, j+1, k+1
			continue
		}
		c := MergeChunk{BaseStart: i, BaseEnd: next, OursStart: j, OursEnd: mo, TheirsStart: k, TheirsEnd: mt}
		for _, r := range refine(c, b, o, t) {
			add(r)
		}
		i, j, k = next, mo, mt
	}
	if chunks == nil {
		chunks = []MergeChunk{}
	}
	return chunks
}

// classify names an unstable region by which sides differ from base.
func classify(c MergeChunk, b, o, t []int) ChunkKind {
	oursChanged := !equalInts(b[c.BaseStart:c.BaseEnd], o[c.OursStart:c.OursEnd])
	theirsChanged := !equalInts(b[c.BaseStart:c.BaseEnd], t[c.TheirsStart:c.TheirsEnd])
	switch {
	case !oursChanged && !theirsChanged:
		return ChunkEqual
	case !theirsChanged:
		return ChunkOurs
	case !oursChanged:
		return ChunkTheirs
	case equalInts(o[c.OursStart:c.OursEnd], t[c.TheirsStart:c.TheirsEnd]):
		return ChunkBoth
	}
	return ChunkConflict
}

// refine classifies an unstable region and, for a conflict, splits off the
// lines both sides agree on.
func refine(c MergeChunk, b, o, t []int) []MergeChunk {
	c.Kind = classify(c, b, o, t)
	if c.Kind != ChunkConflict {
		return []MergeChunk{c}
	}
	if c.BaseStart == c.BaseEnd {
		// Both inserted different text here: align the insertions with each
		// other and keep only the differing parts as conflicts.
		oursPart, theirsPart := o[c.OursStart:c.OursEnd], t[c.TheirsStart:c.TheirsEnd]
		m := matchMap(oursPart, theirsPart)
		var out []MergeChunk
		x, y := 0, 0
		flush := func(toX, toY int) {
			if toX > x || toY > y {
				out = append(out, MergeChunk{Kind: ChunkConflict, BaseStart: c.BaseStart, BaseEnd: c.BaseStart,
					OursStart: c.OursStart + x, OursEnd: c.OursStart + toX, TheirsStart: c.TheirsStart + y, TheirsEnd: c.TheirsStart + toY})
			}
		}
		for xi := 0; xi < len(oursPart); xi++ {
			if m[xi] < 0 {
				continue
			}
			flush(xi, m[xi])
			x, y = xi, m[xi]
			if n := len(out); n > 0 && out[n-1].Kind == ChunkBoth && out[n-1].OursEnd == c.OursStart+x && out[n-1].TheirsEnd == c.TheirsStart+y {
				out[n-1].OursEnd++
				out[n-1].TheirsEnd++
			} else {
				out = append(out, MergeChunk{Kind: ChunkBoth, BaseStart: c.BaseStart, BaseEnd: c.BaseStart,
					OursStart: c.OursStart + x, OursEnd: c.OursStart + x + 1, TheirsStart: c.TheirsStart + y, TheirsEnd: c.TheirsStart + y + 1})
			}
			x, y = x+1, y+1
		}
		flush(len(oursPart), len(theirsPart))
		return out
	}

	// Lines both sides start or end with the same way become their own
	// "both" chunks; the base lines stay with the conflict in the middle.
	pre := 0
	for c.OursStart+pre < c.OursEnd && c.TheirsStart+pre < c.TheirsEnd && o[c.OursStart+pre] == t[c.TheirsStart+pre] {
		pre++
	}
	suf := 0
	for c.OursEnd-suf-1 >= c.OursStart+pre && c.TheirsEnd-suf-1 >= c.TheirsStart+pre && o[c.OursEnd-suf-1] == t[c.TheirsEnd-suf-1] {
		suf++
	}
	if pre == 0 && suf == 0 {
		return []MergeChunk{c}
	}
	var out []MergeChunk
	if pre > 0 {
		out = append(out, MergeChunk{Kind: ChunkBoth, BaseStart: c.BaseStart, BaseEnd: c.BaseStart,
			OursStart: c.OursStart, OursEnd: c.OursStart + pre, TheirsStart: c.TheirsStart, TheirsEnd: c.TheirsStart + pre})
	}
	mid := MergeChunk{BaseStart: c.BaseStart, BaseEnd: c.BaseEnd,
		OursStart: c.OursStart + pre, OursEnd: c.OursEnd - suf, TheirsStart: c.TheirsStart + pre, TheirsEnd: c.TheirsEnd - suf}
	mid.Kind = classify(mid, b, o, t)
	if mid.Kind != ChunkEqual || mid.BaseStart != mid.BaseEnd {
		if mid.Kind == ChunkEqual {
			// Both removed these base lines: the same change on both sides.
			mid.Kind = ChunkBoth
		}
		out = append(out, mid)
	}
	if suf > 0 {
		out = append(out, MergeChunk{Kind: ChunkBoth, BaseStart: c.BaseEnd, BaseEnd: c.BaseEnd,
			OursStart: c.OursEnd - suf, OursEnd: c.OursEnd, TheirsStart: c.TheirsEnd - suf, TheirsEnd: c.TheirsEnd})
	}
	return out
}

func equalInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// matchMap returns, for every element of a, the index of the element of b
// it is aligned with by a longest common subsequence, or -1.
func matchMap(a, b []int) []int {
	m := make([]int, len(a))
	for i := range m {
		m[i] = -1
	}
	// Common prefix and suffix first: cheap, and keeps the diff small.
	pre := 0
	for pre < len(a) && pre < len(b) && a[pre] == b[pre] {
		m[pre] = pre
		pre++
	}
	suf := 0
	for suf < len(a)-pre && suf < len(b)-pre && a[len(a)-1-suf] == b[len(b)-1-suf] {
		m[len(a)-1-suf] = len(b) - 1 - suf
		suf++
	}
	for _, p := range myers(a[pre:len(a)-suf], b[pre:len(b)-suf]) {
		m[pre+p[0]] = pre + p[1]
	}
	return m
}

// maxEditDistance bounds the Myers search; beyond it the middle of the
// files is treated as entirely different (a single change).
const maxEditDistance = 4000

// myers returns the matched index pairs of a shortest edit script between a
// and b (Myers' O(ND) algorithm).
func myers(a, b []int) [][2]int {
	n, m := len(a), len(b)
	if n == 0 || m == 0 {
		return nil
	}
	max := n + m
	if max > 2*maxEditDistance {
		max = 2 * maxEditDistance
	}
	offset := max + 1
	v := make([]int, 2*max+3)
	var trace [][]int
	found := false
	for d := 0; d <= max && !found; d++ {
		snap := make([]int, 2*d+1)
		for k := -d; k <= d; k += 2 {
			var x int
			if k == -d || (k != d && v[offset+k-1] < v[offset+k+1]) {
				x = v[offset+k+1]
			} else {
				x = v[offset+k-1] + 1
			}
			y := x - k
			for x < n && y < m && a[x] == b[y] {
				x, y = x+1, y+1
			}
			v[offset+k] = x
			if x >= n && y >= m {
				found = true
			}
		}
		for k := -d; k <= d; k++ {
			snap[k+d] = v[offset+k]
		}
		trace = append(trace, snap)
	}
	if !found {
		return nil
	}
	// Walk back through the snapshots, collecting each step's diagonal.
	var pairs [][2]int
	x, y := n, m
	for d := len(trace) - 1; d > 0; d-- {
		prev := trace[d-1]
		at := func(k int) int { return prev[k+d-1] }
		k := x - y
		var prevK int
		if k == -d || (k != d && at(k-1) < at(k+1)) {
			prevK = k + 1 // came down: a line of b inserted
		} else {
			prevK = k - 1 // came right: a line of a deleted
		}
		prevX := at(prevK)
		prevY := prevX - prevK
		midX, midY := prevX, prevY+1
		if prevK == k-1 {
			midX, midY = prevX+1, prevY
		}
		for x > midX && y > midY {
			x, y = x-1, y-1
			pairs = append(pairs, [2]int{x, y})
		}
		x, y = prevX, prevY
	}
	for x > 0 && y > 0 {
		x, y = x-1, y-1
		pairs = append(pairs, [2]int{x, y})
	}
	// Reverse into ascending order.
	for l, r := 0, len(pairs)-1; l < r; l, r = l+1, r-1 {
		pairs[l], pairs[r] = pairs[r], pairs[l]
	}
	return pairs
}
