package git

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

// FindOptions is a Find in Files query.
type FindOptions struct {
	Query         string `json:"query"`
	CaseSensitive bool   `json:"caseSensitive"`
	WholeWord     bool   `json:"wholeWord"`
	Regex         bool   `json:"regex"`
	MaxResults    int    `json:"maxResults"` // matching lines; 0 means 2000
}

// FindRange is a match within a line, in UTF-16 code units (Monaco columns
// minus one), end exclusive.
type FindRange struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// FindLine is one matching line.
type FindLine struct {
	Line   int         `json:"line"` // 1-based
	Text   string      `json:"text"` // the line, shortened around the match when very long
	Ranges []FindRange `json:"ranges"`
}

// FindFile groups the matches in one file.
type FindFile struct {
	Path  string     `json:"path"`
	Lines []FindLine `json:"lines"`
}

// FindResult is every match, grouped by file in the order found.
type FindResult struct {
	Files     []FindFile `json:"files"`
	Total     int        `json:"total"`     // matching lines
	Truncated bool       `json:"truncated"` // stopped at MaxResults
	Engine    string     `json:"engine"`    // "ripgrep" or "git grep"
}

const (
	defaultFindResults = 2000
	maxFindLineBytes   = 400
)

// FindInFiles searches the working tree (tracked and untracked files that
// aren't ignored) with ripgrep when it is on PATH, else with git grep.
// Cancelling ctx stops the search.
func (r *Repo) FindInFiles(ctx context.Context, opts FindOptions) (*FindResult, error) {
	if rg, err := exec.LookPath("rg"); err == nil {
		return r.findRipgrep(ctx, rg, opts)
	}
	return r.findGitGrep(ctx, opts)
}

// findCollector groups lines by file and stops at the limit.
type findCollector struct {
	res   *FindResult
	limit int
	index map[string]int
}

func newFindCollector(engine string, limit int) *findCollector {
	if limit <= 0 {
		limit = defaultFindResults
	}
	return &findCollector{res: &FindResult{Files: []FindFile{}, Engine: engine}, limit: limit, index: map[string]int{}}
}

// add records a line; false once the limit is reached.
func (c *findCollector) add(path string, line int, text []byte, byteRanges [][2]int) bool {
	if c.res.Total >= c.limit {
		c.res.Truncated = true
		return false
	}
	i, ok := c.index[path]
	if !ok {
		i = len(c.res.Files)
		c.index[path] = i
		c.res.Files = append(c.res.Files, FindFile{Path: path, Lines: []FindLine{}})
	}
	text = bytes.TrimRight(text, "\r\n")
	shown, ranges := hfClipLine(text, byteRanges)
	c.res.Files[i].Lines = append(c.res.Files[i].Lines, FindLine{Line: line, Text: shown, Ranges: ranges})
	c.res.Total++
	return true
}

// hfClipLine shortens a long line around its first match and converts byte
// ranges to UTF-16 ranges of the shown text.
func hfClipLine(text []byte, byteRanges [][2]int) (string, []FindRange) {
	from, to, prefix := 0, len(text), ""
	if len(text) > maxFindLineBytes {
		first := 0
		if len(byteRanges) > 0 {
			first = byteRanges[0][0]
		}
		from = max(0, first-80)
		for from > 0 && !utf8.RuneStart(text[from]) {
			from--
		}
		to = min(len(text), from+maxFindLineBytes)
		for to < len(text) && !utf8.RuneStart(text[to]) {
			to++
		}
		if from > 0 {
			prefix = "…"
		}
	}
	shown := text[from:to]
	ranges := []FindRange{}
	pre := hfUTF16Len([]byte(prefix))
	for _, br := range byteRanges {
		s, e := br[0]-from, br[1]-from
		if e <= 0 || s >= len(shown) {
			continue
		}
		s, e = max(0, s), min(len(shown), e)
		ranges = append(ranges, FindRange{Start: pre + hfUTF16Len(shown[:s]), End: pre + hfUTF16Len(shown[:e])})
	}
	out := prefix + strings.ToValidUTF8(string(shown), "�")
	if to < len(text) {
		out += "…"
	}
	return out, ranges
}

func hfUTF16Len(b []byte) int {
	n := 0
	for len(b) > 0 {
		r, size := utf8.DecodeRune(b)
		b = b[size:]
		n += len(utf16.Encode([]rune{r}))
	}
	return n
}

// findPattern is the Go regexp equivalent of the query, used to locate the
// matches in lines git grep returns (git grep only says which lines match).
func findPattern(o FindOptions) *regexp.Regexp {
	p := o.Query
	if !o.Regex {
		p = regexp.QuoteMeta(p)
	}
	if o.WholeWord {
		p = `\b(?:` + p + `)\b`
	}
	if !o.CaseSensitive {
		p = "(?i)" + p
	}
	re, err := regexp.Compile(p)
	if err != nil {
		return nil
	}
	return re
}

// rgText is ripgrep's JSON for possibly non-UTF-8 data.
type rgText struct {
	Text  *string `json:"text"`
	Bytes string  `json:"bytes"`
}

func (t rgText) value() []byte {
	if t.Text != nil {
		return []byte(*t.Text)
	}
	b, _ := base64.StdEncoding.DecodeString(t.Bytes)
	return b
}

type rgMessage struct {
	Type string `json:"type"`
	Data struct {
		Path       rgText `json:"path"`
		Lines      rgText `json:"lines"`
		LineNumber int    `json:"line_number"`
		Submatches []struct {
			Start int `json:"start"`
			End   int `json:"end"`
		} `json:"submatches"`
	} `json:"data"`
}

func (r *Repo) findRipgrep(ctx context.Context, rg string, o FindOptions) (*FindResult, error) {
	col := newFindCollector("ripgrep", o.MaxResults)
	if o.Query == "" {
		return col.res, nil
	}
	args := []string{"--json", "--no-config", "--hidden", "--glob", "!.git", "--max-filesize", "4M", "--no-messages"}
	if !o.Regex {
		args = append(args, "--fixed-strings")
	}
	if o.CaseSensitive {
		args = append(args, "--case-sensitive")
	} else {
		args = append(args, "--ignore-case")
	}
	if o.WholeWord {
		args = append(args, "--word-regexp")
	}
	args = append(args, "--regexp", o.Query)
	_, _, err := hfStreamLines(ctx, r.Root, rg, args, nil, func(line []byte) bool {
		var m rgMessage
		if json.Unmarshal(line, &m) != nil || m.Type != "match" {
			return true
		}
		path := strings.TrimPrefix(string(m.Data.Path.value()), "./")
		ranges := make([][2]int, 0, len(m.Data.Submatches))
		for _, s := range m.Data.Submatches {
			ranges = append(ranges, [2]int{s.Start, s.End})
		}
		return col.add(path, m.Data.LineNumber, m.Data.Lines.value(), ranges)
	})
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	// Exit status 1 means "no matches"; 2 can mean some files were unreadable.
	var exit *exec.ExitError
	if err != nil && !(errors.As(err, &exit) && exit.ExitCode() <= 2) {
		return nil, err
	}
	return col.res, nil
}

func (r *Repo) findGitGrep(ctx context.Context, o FindOptions) (*FindResult, error) {
	col := newFindCollector("git grep", o.MaxResults)
	if o.Query == "" {
		return col.res, nil
	}
	args := []string{"-c", "core.quotePath=false", "grep", "-z", "-n", "-I", "--untracked", "--no-color"}
	if o.Regex {
		args = append(args, "-E")
	} else {
		args = append(args, "-F")
	}
	if !o.CaseSensitive {
		args = append(args, "-i")
	}
	if o.WholeWord {
		args = append(args, "-w")
	}
	args = append(args, "-e", o.Query)
	re := findPattern(o)
	env := append(os.Environ(), "GIT_LITERAL_PATHSPECS=1", "GIT_TERMINAL_PROMPT=0")
	start := time.Now()
	var stderr bytes.Buffer
	cmd, _, err := hfStreamLines(ctx, r.Root, gitPath(), args, &hfStreamOpts{env: env, stderr: &stderr}, func(line []byte) bool {
		// <path> NUL <line> NUL <text>
		path, rest, ok := bytes.Cut(line, []byte{0})
		if !ok {
			return true
		}
		num, text, ok := bytes.Cut(rest, []byte{0})
		if !ok {
			return true
		}
		n, _ := strconv.Atoi(string(num))
		text = bytes.TrimRight(text, "\r\n")
		var ranges [][2]int
		if re != nil {
			for _, m := range re.FindAllIndex(text, 50) {
				if m[1] > m[0] {
					ranges = append(ranges, [2]int{m[0], m[1]})
				}
			}
		}
		return col.add(string(path), n, text, ranges)
	})
	record(r.Root, args, start, cmd, err, stderr.String())
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	var exit *exec.ExitError
	if err != nil && !(errors.As(err, &exit) && exit.ExitCode() == 1) { // 1: no matches
		return nil, &Error{Args: args, Output: stderr.String(), Err: err}
	}
	return col.res, nil
}

type hfStreamOpts struct {
	env    []string
	stderr io.Writer
}

// hfStreamLines runs a command and calls onLine with each line of its output
// until onLine returns false, which stops the command (stopped is then true
// and the kill is not reported as an error).
func hfStreamLines(ctx context.Context, dir, name string, args []string, o *hfStreamOpts, onLine func([]byte) bool) (cmd *exec.Cmd, stopped bool, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd = exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	if o != nil {
		cmd.Env = o.env
		cmd.Stderr = o.stderr
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return cmd, false, err
	}
	if err := cmd.Start(); err != nil {
		return cmd, false, err
	}
	br := bufio.NewReaderSize(out, 64<<10)
	for {
		line, rerr := br.ReadBytes('\n')
		if len(line) > 0 && !onLine(line) {
			stopped = true
			cancel()
			break
		}
		if rerr != nil {
			break
		}
	}
	_, _ = io.Copy(io.Discard, br)
	err = cmd.Wait()
	if stopped {
		err = nil
	}
	return cmd, stopped, err
}
