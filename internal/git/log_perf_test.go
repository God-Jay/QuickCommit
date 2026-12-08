package git

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// TestLogQueryLargeHistory times a 100k-commit history with branches.
// Run with QC_PERF=1 go test -run LargeHistory -v ./internal/git/
func TestLogQueryLargeHistory(t *testing.T) {
	if os.Getenv("QC_PERF") == "" {
		t.Skip("set QC_PERF=1 to run")
	}
	r := newRepo(t)
	const n = 100000
	var b strings.Builder
	// fast-import: main gets a commit per step; every 50 steps a side branch
	// of 5 commits forks and is merged back.
	mark := 0
	commit := func(ref string, from int, merge int, msg string) int {
		mark++
		fmt.Fprintf(&b, "commit %s\nmark :%d\ncommitter T <t@example.com> %d +0000\ndata %d\n%s\n", ref, mark, 1600000000+mark, len(msg), msg)
		if from > 0 {
			fmt.Fprintf(&b, "from :%d\n", from)
		}
		if merge > 0 {
			fmt.Fprintf(&b, "merge :%d\n", merge)
		}
		fmt.Fprintf(&b, "M 644 inline f%d.txt\ndata 2\n%d\n\n", mark%100, mark%10)
		return mark
	}
	last := 0
	for mark < n {
		last = commit("refs/heads/main", last, 0, "main")
		if mark%50 == 0 {
			side := last
			for i := 0; i < 5; i++ {
				side = commit("refs/heads/side", side, 0, "side")
			}
			last = commit("refs/heads/main", last, side, "merge")
		}
	}
	cmd := exec.Command(gitPath(), "fast-import", "--quiet")
	cmd.Dir = r.Root
	cmd.Stdin = strings.NewReader(b.String())
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	sh(t, r.Root, "git", "reset", "-q", "--hard", "main")

	var c LogCache
	start := time.Now()
	q, err := c.Query(ctx, r, LogFilter{})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("query: %d rows, width %d, %v", q.Result.Total, q.Result.MaxWidth, time.Since(start))
	start = time.Now()
	if _, err := c.Query(ctx, r, LogFilter{}); err != nil {
		t.Fatal(err)
	}
	t.Logf("cached query: %v", time.Since(start))
	start = time.Now()
	rows, err := q.Page(ctx, r, q.Result.Total/2, 500)
	if err != nil || len(rows) != 500 {
		t.Fatal(err)
	}
	t.Logf("page in the middle: %v", time.Since(start))
}
