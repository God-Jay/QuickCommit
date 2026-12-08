package git

import (
	"math/rand"
	"reflect"
	"strings"
	"testing"
)

func lines(s string) []string { return SplitLines(s) }

func TestSplitLines(t *testing.T) {
	cases := map[string][]string{
		"":         {},
		"a":        {"a"},
		"a\n":      {"a\n"},
		"a\nb":     {"a\n", "b"},
		"a\n\nb\n": {"a\n", "\n", "b\n"},
	}
	for in, want := range cases {
		if got := SplitLines(in); !reflect.DeepEqual(got, want) {
			t.Errorf("SplitLines(%q) = %q, want %q", in, got, want)
		}
	}
}

// resolve builds the merge result taking one side for every chunk:
// pick(conflict) decides conflicts.
func resolve(chunks []MergeChunk, base, ours, theirs []string, conflict func(c MergeChunk) []string) string {
	var b strings.Builder
	for _, c := range chunks {
		var part []string
		switch c.Kind {
		case ChunkEqual:
			part = base[c.BaseStart:c.BaseEnd]
		case ChunkOurs, ChunkBoth:
			part = ours[c.OursStart:c.OursEnd]
		case ChunkTheirs:
			part = theirs[c.TheirsStart:c.TheirsEnd]
		case ChunkConflict:
			part = conflict(c)
		}
		b.WriteString(strings.Join(part, ""))
	}
	return b.String()
}

func kinds(chunks []MergeChunk) []ChunkKind {
	var k []ChunkKind
	for _, c := range chunks {
		k = append(k, c.Kind)
	}
	return k
}

func checkCover(t *testing.T, chunks []MergeChunk, base, ours, theirs []string) {
	t.Helper()
	bi, oi, ti := 0, 0, 0
	for _, c := range chunks {
		if c.BaseStart != bi || c.OursStart != oi || c.TheirsStart != ti {
			t.Fatalf("chunk %+v does not continue at %d/%d/%d", c, bi, oi, ti)
		}
		if c.BaseEnd < c.BaseStart || c.OursEnd < c.OursStart || c.TheirsEnd < c.TheirsStart {
			t.Fatalf("bad chunk %+v", c)
		}
		if c.Kind == ChunkEqual {
			if !reflect.DeepEqual(base[c.BaseStart:c.BaseEnd], ours[c.OursStart:c.OursEnd]) || !reflect.DeepEqual(base[c.BaseStart:c.BaseEnd], theirs[c.TheirsStart:c.TheirsEnd]) {
				t.Fatalf("equal chunk %+v is not equal", c)
			}
		}
		bi, oi, ti = c.BaseEnd, c.OursEnd, c.TheirsEnd
	}
	if bi != len(base) || oi != len(ours) || ti != len(theirs) {
		t.Fatalf("chunks end at %d/%d/%d, want %d/%d/%d", bi, oi, ti, len(base), len(ours), len(theirs))
	}
}

func TestMerge3NonConflicting(t *testing.T) {
	base := lines("a\nb\nc\nd\ne\nf\n")
	ours := lines("A\nb\nc\nd\ne\nf\n")      // changes the first line
	theirs := lines("a\nb\nc\nd\ne\nf\ng\n") // appends a line
	chunks := Merge3(base, ours, theirs)
	checkCover(t, chunks, base, ours, theirs)
	if want := []ChunkKind{ChunkOurs, ChunkEqual, ChunkTheirs}; !reflect.DeepEqual(kinds(chunks), want) {
		t.Fatalf("kinds = %v, want %v (%+v)", kinds(chunks), want, chunks)
	}
	got := resolve(chunks, base, ours, theirs, func(MergeChunk) []string { t.Fatal("unexpected conflict"); return nil })
	if got != "A\nb\nc\nd\ne\nf\ng\n" {
		t.Fatalf("merged = %q", got)
	}
}

func TestMerge3Conflict(t *testing.T) {
	base := lines("a\nb\nc\n")
	ours := lines("a\nours\nc\n")
	theirs := lines("a\ntheirs\nc\n")
	chunks := Merge3(base, ours, theirs)
	checkCover(t, chunks, base, ours, theirs)
	if want := []ChunkKind{ChunkEqual, ChunkConflict, ChunkEqual}; !reflect.DeepEqual(kinds(chunks), want) {
		t.Fatalf("kinds = %v, want %v", kinds(chunks), want)
	}
	c := chunks[1]
	if strings.Join(ours[c.OursStart:c.OursEnd], "") != "ours\n" || strings.Join(theirs[c.TheirsStart:c.TheirsEnd], "") != "theirs\n" || strings.Join(base[c.BaseStart:c.BaseEnd], "") != "b\n" {
		t.Fatalf("conflict chunk %+v", c)
	}
}

func TestMerge3SameChangeAndAdjacent(t *testing.T) {
	base := lines("1\n2\n3\n4\n5\n6\n7\n8\n")
	ours := lines("1\nX\n3\n4\n5\n6\n7\nours8\n")
	theirs := lines("1\nX\n3\n4\n5\n6\n7\ntheirs8\n")
	chunks := Merge3(base, ours, theirs)
	checkCover(t, chunks, base, ours, theirs)
	if want := []ChunkKind{ChunkEqual, ChunkBoth, ChunkEqual, ChunkConflict}; !reflect.DeepEqual(kinds(chunks), want) {
		t.Fatalf("kinds = %v, want %v", kinds(chunks), want)
	}

	// Changes to neighbouring lines conflict, as in git.
	ours = lines("1\nO\n3\n4\n5\n6\n7\n8\n")
	theirs = lines("1\n2\nT\n4\n5\n6\n7\n8\n")
	chunks = Merge3(base, ours, theirs)
	checkCover(t, chunks, base, ours, theirs)
	if want := []ChunkKind{ChunkEqual, ChunkConflict, ChunkEqual}; !reflect.DeepEqual(kinds(chunks), want) {
		t.Fatalf("adjacent: kinds = %v, want %v", kinds(chunks), want)
	}
}

func TestMerge3DeletionsAndEmptyBase(t *testing.T) {
	base := lines("a\nb\nc\nd\n")
	ours := lines("a\nd\n") // deletes b, c
	theirs := lines("a\nb\nc\nd\ne\n")
	chunks := Merge3(base, ours, theirs)
	checkCover(t, chunks, base, ours, theirs)
	got := resolve(chunks, base, ours, theirs, func(MergeChunk) []string { t.Fatal("unexpected conflict"); return nil })
	if got != "a\nd\ne\n" {
		t.Fatalf("merged = %q", got)
	}

	// Added by both: no base. The common lines are not conflicts.
	ours = lines("package x\n\nfunc A() {}\n\nfunc Ours() {}\n")
	theirs = lines("package x\n\nfunc A() {}\n\nfunc Theirs() {}\n")
	chunks = Merge3(nil, ours, theirs)
	checkCover(t, chunks, nil, ours, theirs)
	if want := []ChunkKind{ChunkBoth, ChunkConflict}; !reflect.DeepEqual(kinds(chunks), want) {
		t.Fatalf("both added: kinds = %v, want %v (%+v)", kinds(chunks), want, chunks)
	}
	if c := chunks[1]; strings.Join(ours[c.OursStart:c.OursEnd], "") != "func Ours() {}\n" {
		t.Fatalf("conflict = %q", ours[c.OursStart:c.OursEnd])
	}

	// Identical files: one equal chunk; all empty: nothing.
	if got := Merge3(base, base, base); len(got) != 1 || got[0].Kind != ChunkEqual {
		t.Fatalf("identical = %+v", got)
	}
	if got := Merge3(nil, nil, nil); len(got) != 0 {
		t.Fatalf("empty = %+v", got)
	}
}

func TestMerge3NarrowsConflictEdges(t *testing.T) {
	base := lines("a\nold\nz\n")
	ours := lines("a\nsame\nmine\nz\n")
	theirs := lines("a\nsame\nyours\nz\n")
	chunks := Merge3(base, ours, theirs)
	checkCover(t, chunks, base, ours, theirs)
	if want := []ChunkKind{ChunkEqual, ChunkBoth, ChunkConflict, ChunkEqual}; !reflect.DeepEqual(kinds(chunks), want) {
		t.Fatalf("kinds = %v, want %v (%+v)", kinds(chunks), want, chunks)
	}
}

// lcsLen is the textbook DP, to check myers finds a longest subsequence.
func lcsLen(a, b []int) int {
	dp := make([][]int, len(a)+1)
	for i := range dp {
		dp[i] = make([]int, len(b)+1)
	}
	for i := len(a) - 1; i >= 0; i-- {
		for j := len(b) - 1; j >= 0; j-- {
			if a[i] == b[j] {
				dp[i][j] = dp[i+1][j+1] + 1
			} else {
				dp[i][j] = max(dp[i+1][j], dp[i][j+1])
			}
		}
	}
	return dp[0][0]
}

func TestMyersIsLongestCommonSubsequence(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	for n := 0; n < 500; n++ {
		a := make([]int, rng.Intn(15))
		b := make([]int, rng.Intn(15))
		for i := range a {
			a[i] = rng.Intn(4)
		}
		for i := range b {
			b[i] = rng.Intn(4)
		}
		pairs := myers(a, b)
		px, py := -1, -1
		for _, p := range pairs {
			if p[0] <= px || p[1] <= py || a[p[0]] != b[p[1]] {
				t.Fatalf("a=%v b=%v: bad pairs %v", a, b, pairs)
			}
			px, py = p[0], p[1]
		}
		if len(pairs) != lcsLen(a, b) {
			t.Fatalf("a=%v b=%v: %d pairs, LCS is %d", a, b, len(pairs), lcsLen(a, b))
		}
	}
}

func TestMerge3RandomCoversAndReproduces(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	words := []string{"a\n", "b\n", "c\n", "d\n", "e\n"}
	gen := func() []string {
		out := make([]string, rng.Intn(10))
		for i := range out {
			out[i] = words[rng.Intn(len(words))]
		}
		return out
	}
	mutate := func(src []string) []string {
		out := append([]string(nil), src...)
		for n := rng.Intn(3); n > 0; n-- {
			switch i := rng.Intn(len(out) + 1); {
			case len(out) > 0 && i < len(out) && rng.Intn(2) == 0:
				out = append(out[:i], out[i+1:]...)
			default:
				out = append(out[:i], append([]string{words[rng.Intn(len(words))]}, out[i:]...)...)
			}
		}
		return out
	}
	for n := 0; n < 2000; n++ {
		base := gen()
		ours, theirs := mutate(base), mutate(base)
		chunks := Merge3(base, ours, theirs)
		checkCover(t, chunks, base, ours, theirs)
		// Taking ours everywhere a side is chosen gives ours when theirs == base.
		if got := resolve(Merge3(base, ours, base), base, ours, base, func(MergeChunk) []string { t.Fatal("conflict with an unchanged side"); return nil }); got != strings.Join(ours, "") {
			t.Fatalf("base=%q ours=%q: got %q", base, ours, got)
		}
	}
}
