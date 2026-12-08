package git

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// HunkLine is one changed line of a hunk.
type HunkLine struct {
	Kind    string `json:"kind"`    // "+" added, "-" removed
	Text    string `json:"text"`    // the line without its newline
	OldLine int    `json:"oldLine"` // line number at HEAD; 0 for added lines
	NewLine int    `json:"newLine"` // line number in the working tree; 0 for removed lines
	NoEOL   bool   `json:"noEol"`   // the last line of its file, without a trailing newline
}

// Hunk is one block of consecutive changes, as `git diff -U0` reports it.
// Start/Lines follow the unified diff convention: when Lines is 0, Start is
// the line before the change.
type Hunk struct {
	ID       string     `json:"id"`
	OldStart int        `json:"oldStart"`
	OldLines int        `json:"oldLines"`
	NewStart int        `json:"newStart"`
	NewLines int        `json:"newLines"`
	Lines    []HunkLine `json:"lines"`
}

// FileHunks is the HEAD-vs-working-tree diff of one file, split into hunks.
type FileHunks struct {
	Path string `json:"path"`
	// Hash identifies this exact diff. A selection made against one hash is
	// only valid while the file's diff still has it.
	Hash  string `json:"hash"`
	Hunks []Hunk `json:"hunks"`
	// Selectable is false when only the whole file can be included (binary,
	// renamed, submodule, conflict, mode-only or type changes).
	Selectable bool `json:"selectable"`
	Binary     bool `json:"binary"`

	header []string // the diff's file header lines, up to the first @@
}

// HunkSelection picks lines of one hunk. All includes the whole hunk; else
// Lines lists indexes into Hunk.Lines.
type HunkSelection struct {
	ID    string `json:"id"`
	All   bool   `json:"all"`
	Lines []int  `json:"lines"`
}

// FileSelection is the part of one file to commit, shelve or roll back.
// Hunks not listed are left out.
type FileSelection struct {
	Path  string          `json:"path"`
	Hash  string          `json:"hash"` // FileHunks.Hash the selection was made against; "" skips the check
	Hunks []HunkSelection `json:"hunks"`
}

// ErrDiffChanged means a selection no longer matches the file.
var ErrDiffChanged = errors.New("changed since its diff was shown; refresh and check the selection again")

// emptyTreeID returns the id of the empty tree, the base of an unborn branch.
func (r *Repo) emptyTreeID(ctx context.Context) (string, error) {
	out, err := r.gitWith(ctx, nil, []byte{}, "hash-object", "-t", "tree", "--stdin")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// changesBase is HEAD, or the empty tree on an unborn branch.
func (r *Repo) changesBase(ctx context.Context) (string, error) {
	if r.HasHead(ctx) {
		return "HEAD", nil
	}
	return r.emptyTreeID(ctx)
}

// hunkDiffArgs are the flags that make `git diff` output independent of the
// user's diff configuration, which would otherwise change what we parse.
func hunkDiffArgs(extra ...string) []string {
	args := []string{"--no-optional-locks", "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative",
		"--src-prefix=a/", "--dst-prefix=b/", "--ignore-submodules=none"}
	return append(args, extra...)
}

// withIntentToAdd runs fn with an environment whose index knows the given
// untracked paths (as intent-to-add), so `git diff HEAD` shows them as new
// files. The user's index is not touched.
func (r *Repo) withIntentToAdd(ctx context.Context, untracked []string, fn func(env []string) error) error {
	if len(untracked) == 0 {
		return fn(nil)
	}
	f, err := os.CreateTemp(r.GitDir, "quickcommit-index-*")
	if err != nil {
		return err
	}
	name := f.Name()
	f.Close()
	defer os.Remove(name)
	defer os.Remove(name + ".lock")
	env := []string{"GIT_INDEX_FILE=" + name}
	if err := copyFile(indexPath(r.GitDir), name); err != nil {
		os.Remove(name)
		if r.HasHead(ctx) {
			if _, err := r.gitWith(ctx, env, nil, "read-tree", "HEAD"); err != nil {
				return err
			}
		}
	}
	if _, err := r.gitWith(ctx, env, nulJoin(untracked), "add", "-N", "--pathspec-from-file=-", "--pathspec-file-nul"); err != nil {
		return err
	}
	return fn(env)
}

// FileHunks reads the diff of one changed file against HEAD.
func (r *Repo) FileHunks(ctx context.Context, c Change) (*FileHunks, error) {
	if !filepath.IsLocal(filepath.FromSlash(c.Path)) {
		return nil, fmt.Errorf("path outside the repository: %q", c.Path)
	}
	fh := &FileHunks{Path: c.Path, Hunks: []Hunk{}}
	if c.Submodule || c.Status == StatusConflict || c.Status == StatusRenamed {
		return fh, nil
	}
	base, err := r.changesBase(ctx)
	if err != nil {
		return nil, err
	}
	var untracked []string
	if c.Status == StatusUntracked {
		untracked = []string{c.Path}
	}
	var out []byte
	err = r.withIntentToAdd(ctx, untracked, func(env []string) error {
		var err error
		out, err = r.gitWith(ctx, env, nil, hunkDiffArgs("-U0", "--no-renames", base, "--", c.Path)...)
		return err
	})
	if err != nil {
		return nil, err
	}
	sum := sha1.Sum(out)
	fh.Hash = hex.EncodeToString(sum[:])
	header, hunks, binary, multi, err := parseFileDiff(out)
	if err != nil {
		return nil, err
	}
	fh.header = header
	fh.Binary = binary
	if multi || binary {
		return fh, nil
	}
	fh.Hunks = hunks
	fh.Selectable = len(hunks) > 0 && !hunkHeaderHas(header, "old mode ") && !hunkHeaderHas(header, "new mode ")
	return fh, nil
}

func hunkHeaderHas(header []string, prefix string) bool {
	for _, h := range header {
		if strings.HasPrefix(h, prefix) {
			return true
		}
	}
	return false
}

// parseFileDiff splits `git diff -U0` output for one path into its header
// and hunks. multi is set when git reported more than one file (a type
// change), which only whole-file operations handle.
func parseFileDiff(out []byte) (header []string, hunks []Hunk, binary, multi bool, err error) {
	if len(out) == 0 {
		return nil, nil, false, false, nil
	}
	text := string(out)
	text = strings.TrimSuffix(text, "\n")
	lines := strings.Split(text, "\n")
	files := 0
	var cur *Hunk
	oldNo, newNo := 0, 0
	for _, l := range lines {
		switch {
		case strings.HasPrefix(l, "diff --git "):
			files++
			if files > 1 {
				return header, nil, binary, true, nil
			}
			header = append(header, l)
		case strings.HasPrefix(l, "@@"):
			h, err := parseHunkHeader(l)
			if err != nil {
				return nil, nil, false, false, err
			}
			hunks = append(hunks, h)
			cur = &hunks[len(hunks)-1]
			oldNo, newNo = h.OldStart, h.NewStart
		case cur == nil:
			if strings.HasPrefix(l, "Binary files ") || l == "GIT binary patch" {
				binary = true
			}
			header = append(header, l)
		case strings.HasPrefix(l, "-"):
			cur.Lines = append(cur.Lines, HunkLine{Kind: "-", Text: l[1:], OldLine: oldNo})
			oldNo++
		case strings.HasPrefix(l, "+"):
			cur.Lines = append(cur.Lines, HunkLine{Kind: "+", Text: l[1:], NewLine: newNo})
			newNo++
		case strings.HasPrefix(l, "\\"):
			if n := len(cur.Lines); n > 0 {
				cur.Lines[n-1].NoEOL = true
			}
		case strings.HasPrefix(l, " "):
			return nil, nil, false, false, fmt.Errorf("unexpected context line in a zero-context diff")
		}
	}
	for i := range hunks {
		h := &hunks[i]
		sum := sha1.New()
		fmt.Fprintf(sum, "%d,%d,%d,%d\n", h.OldStart, h.OldLines, h.NewStart, h.NewLines)
		for _, l := range h.Lines {
			fmt.Fprintf(sum, "%s%s%v\n", l.Kind, l.Text, l.NoEOL)
		}
		h.ID = fmt.Sprintf("%d-%s", i, hex.EncodeToString(sum.Sum(nil))[:12])
	}
	return header, hunks, binary, false, nil
}

// parseHunkHeader reads "@@ -a[,b] +c[,d] @@".
func parseHunkHeader(l string) (Hunk, error) {
	var h Hunk
	f := strings.Fields(l)
	if len(f) < 3 || !strings.HasPrefix(f[1], "-") || !strings.HasPrefix(f[2], "+") {
		return h, fmt.Errorf("bad hunk header %q", l)
	}
	var err1, err2 error
	h.OldStart, h.OldLines, err1 = parseHunkRange(f[1][1:])
	h.NewStart, h.NewLines, err2 = parseHunkRange(f[2][1:])
	if err1 != nil || err2 != nil {
		return h, fmt.Errorf("bad hunk header %q", l)
	}
	return h, nil
}

func parseHunkRange(s string) (start, count int, err error) {
	a, b, hasCount := strings.Cut(s, ",")
	if start, err = strconv.Atoi(a); err != nil {
		return
	}
	count = 1
	if hasCount {
		count, err = strconv.Atoi(b)
	}
	return
}

// patchLine is a line of a generated patch.
type patchLine struct {
	kind  byte // '+', '-', ' '
	text  string
	noEOL bool
}

// BuildPatch turns a selection into a zero-context patch, to apply with
// --unidiff-zero.
//
// forward (commit, create patch): the patch goes from HEAD to HEAD plus the
// selected lines. Unselected added lines are dropped and unselected removed
// lines become context.
//
// !forward (rollback): the patch goes from the working tree minus the
// selected lines to the working tree, for `git apply -R`. Unselected removed
// lines are dropped and unselected added lines become context.
//
// It returns nil when nothing is selected, and full when every line is.
func (fh *FileHunks) BuildPatch(sel []HunkSelection, forward bool) (patch []byte, full bool, err error) {
	if !fh.Selectable {
		return nil, false, fmt.Errorf("%s: only the whole file can be selected", fh.Path)
	}
	byID := make(map[string]HunkSelection, len(sel))
	for _, s := range sel {
		byID[s.ID] = s
	}
	known := map[string]bool{}
	for _, h := range fh.Hunks {
		known[h.ID] = true
	}
	for _, s := range sel {
		if !known[s.ID] {
			return nil, false, fmt.Errorf("%s %w", fh.Path, ErrDiffChanged)
		}
	}

	full = true
	var body bytes.Buffer
	delta := 0 // new minus old line count of the hunks emitted so far
	emitted := false
	for _, h := range fh.Hunks {
		s, ok := byID[h.ID]
		picked := make([]bool, len(h.Lines))
		if ok && s.All {
			for i := range picked {
				picked[i] = true
			}
		} else if ok {
			for _, i := range s.Lines {
				if i < 0 || i >= len(h.Lines) {
					return nil, false, fmt.Errorf("%s %w", fh.Path, ErrDiffChanged)
				}
				picked[i] = true
			}
		}
		var lines []patchLine
		changed := false
		for i, l := range h.Lines {
			kind := l.Kind[0]
			switch {
			case picked[i]:
				lines = append(lines, patchLine{kind, l.Text, l.NoEOL})
				changed = true
			case (kind == '-') == forward:
				lines = append(lines, patchLine{' ', l.Text, l.NoEOL})
				full = false
			default:
				full = false // dropped
			}
		}
		if !changed {
			continue
		}
		lines = fixNoEOL(lines)
		oldN, newN := 0, 0
		for _, l := range lines {
			if l.kind != '+' {
				oldN++
			}
			if l.kind != '-' {
				newN++
			}
		}
		// Positions: the fixed side keeps its numbers; the other side is
		// shifted by what the hunks before this one changed.
		var oldStart, newStart int
		if forward {
			before := h.OldStart
			if h.OldLines > 0 {
				before--
			}
			oldStart = h.OldStart
			newStart = before + delta
			if newN > 0 {
				newStart++
			}
		} else {
			before := h.NewStart
			if h.NewLines > 0 {
				before--
			}
			newStart = h.NewStart
			oldStart = before - delta
			if oldN > 0 {
				oldStart++
			}
		}
		delta += newN - oldN
		emitted = true
		fmt.Fprintf(&body, "@@ -%d,%d +%d,%d @@\n", oldStart, oldN, newStart, newN)
		for _, l := range lines {
			body.WriteByte(l.kind)
			body.WriteString(l.text)
			body.WriteByte('\n')
			if l.noEOL {
				body.WriteString("\\ No newline at end of file\n")
			}
		}
	}
	if !emitted {
		return nil, false, nil
	}
	var out bytes.Buffer
	for _, h := range fh.header {
		if !full {
			h = fh.partialHeaderLine(h, forward)
			if h == "" {
				continue
			}
		}
		out.WriteString(h)
		out.WriteByte('\n')
	}
	out.Write(body.Bytes())
	return out.Bytes(), full, nil
}

// partialHeaderLine adapts a header line for a patch that only carries part
// of the changes: a deleted file is then only shortened, and (for rollback)
// a new file is only shortened rather than removed. "" drops the line.
func (fh *FileHunks) partialHeaderLine(h string, forward bool) string {
	switch {
	case strings.HasPrefix(h, "index "):
		return ""
	case forward && strings.HasPrefix(h, "deleted file mode "):
		return ""
	case !forward && strings.HasPrefix(h, "new file mode "):
		return ""
	case forward && h == "+++ /dev/null":
		return twinLine(fh.headerLine("--- "), "--- ", "+++ ", "a/", "b/")
	case !forward && h == "--- /dev/null":
		return twinLine(fh.headerLine("+++ "), "+++ ", "--- ", "b/", "a/")
	}
	return h
}

func (fh *FileHunks) headerLine(prefix string) string {
	for _, h := range fh.header {
		if strings.HasPrefix(h, prefix) {
			return h
		}
	}
	return ""
}

// twinLine turns "--- a/p" into "+++ b/p" (or back), keeping git's quoting.
func twinLine(line, from, to, fromPrefix, toPrefix string) string {
	rest := strings.TrimPrefix(line, from)
	quoted := strings.HasPrefix(rest, `"`)
	if quoted {
		rest = rest[1:]
	}
	rest = toPrefix + strings.TrimPrefix(rest, fromPrefix)
	if quoted {
		rest = `"` + rest
	}
	return to + rest
}

// fixNoEOL keeps "no newline at end of file" markers valid after lines were
// dropped or turned into context: only the last line of each side may lack
// a newline.
func fixNoEOL(lines []patchLine) []patchLine {
	lastOld, lastNew := -1, -1
	for i, l := range lines {
		if l.kind != '+' {
			lastOld = i
		}
		if l.kind != '-' {
			lastNew = i
		}
	}
	var out []patchLine
	for i, l := range lines {
		if !l.noEOL {
			out = append(out, l)
			continue
		}
		switch l.kind {
		case '-':
			l.noEOL = i == lastOld
			out = append(out, l)
		case '+':
			l.noEOL = i == lastNew
			out = append(out, l)
		default:
			if i == lastOld && i == lastNew {
				out = append(out, l)
				continue
			}
			out = append(out,
				patchLine{'-', l.text, i == lastOld},
				patchLine{'+', l.text, i == lastNew})
		}
	}
	return out
}
