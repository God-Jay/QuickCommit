// Package checks runs the optional before-commit checks (gofmt, goimports,
// golangci-lint, go test) on the Go files about to be committed.
package checks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"

	"quickcommit/internal/settings"
)

// Problem is one finding. Path is relative to the repository root (empty
// for findings not tied to a file, such as a failing test run).
type Problem struct {
	Check   string `json:"check"` // "gofmt", "goimports", "golangci-lint", "go test"
	Path    string `json:"path"`
	Line    int    `json:"line"`
	Message string `json:"message"`
}

// Result is what a run found, plus the checks that were skipped because
// their tool isn't installed.
type Result struct {
	Problems []Problem `json:"problems"`
	Skipped  []string  `json:"skipped"`
	Ran      []string  `json:"ran"`
}

// Enabled reports whether any check is switched on.
func Enabled(c settings.Checks) bool {
	return c.Gofmt || c.Goimports || c.GolangciLint || strings.TrimSpace(c.GoTest) != ""
}

// Run checks the Go files among paths (relative to root; deleted files are
// ignored). progress gets a line before each step.
func Run(ctx context.Context, root string, paths []string, c settings.Checks, progress func(string)) (*Result, error) {
	if progress == nil {
		progress = func(string) {}
	}
	res := &Result{Problems: []Problem{}, Skipped: []string{}, Ran: []string{}}
	var files []string
	for _, p := range paths {
		if !strings.HasSuffix(p, ".go") || !filepath.IsLocal(filepath.FromSlash(p)) {
			continue
		}
		if st, err := os.Stat(filepath.Join(root, filepath.FromSlash(p))); err == nil && st.Mode().IsRegular() {
			files = append(files, p)
		}
	}
	if len(files) == 0 || !Enabled(c) {
		return res, nil
	}
	sort.Strings(files)
	env := toolEnv()

	if c.Gofmt {
		if tool := FindTool("gofmt"); tool == "" {
			res.Skipped = append(res.Skipped, "gofmt")
		} else {
			progress("gofmt")
			res.Ran = append(res.Ran, "gofmt")
			ps, err := listUnformatted(ctx, root, env, "gofmt", tool, files)
			if err != nil {
				return nil, err
			}
			res.Problems = append(res.Problems, ps...)
		}
	}
	if c.Goimports {
		if tool := FindTool("goimports"); tool == "" {
			res.Skipped = append(res.Skipped, "goimports")
		} else {
			progress("goimports")
			res.Ran = append(res.Ran, "goimports")
			ps, err := listUnformatted(ctx, root, env, "goimports", tool, files)
			if err != nil {
				return nil, err
			}
			res.Problems = append(res.Problems, ps...)
		}
	}

	modules := byModule(root, files)
	if c.GolangciLint {
		if tool := FindTool("golangci-lint"); tool == "" {
			res.Skipped = append(res.Skipped, "golangci-lint")
		} else {
			res.Ran = append(res.Ran, "golangci-lint")
			for _, m := range modules {
				progress("golangci-lint " + rel(root, m.dir))
				ps, err := lint(ctx, root, env, tool, m)
				if err != nil {
					return nil, err
				}
				res.Problems = append(res.Problems, ps...)
			}
		}
	}
	if pattern := strings.Fields(c.GoTest); len(pattern) > 0 {
		if tool := FindTool("go"); tool == "" {
			res.Skipped = append(res.Skipped, "go test")
		} else {
			res.Ran = append(res.Ran, "go test")
			for _, m := range modules {
				progress("go test " + strings.Join(pattern, " "))
				p, err := goTest(ctx, root, env, tool, m.dir, pattern)
				if err != nil {
					return nil, err
				}
				if p != nil {
					res.Problems = append(res.Problems, *p)
				}
			}
		}
	}
	return res, nil
}

// listUnformatted runs `<tool> -l` and reports each listed file, plus parse
// errors from stderr.
func listUnformatted(ctx context.Context, root string, env []string, name, tool string, files []string) ([]Problem, error) {
	args := append([]string{"-l"}, fromSlash(files)...)
	stdout, stderr, err := runTool(ctx, root, env, tool, args...)
	if err != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	var ps []Problem
	for _, l := range strings.Split(strings.TrimSpace(stdout), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			ps = append(ps, Problem{Check: name, Path: filepath.ToSlash(l), Message: "File is not " + name + "-formatted"})
		}
	}
	ps = append(ps, parseLocated(root, name, stderr)...)
	if err != nil && len(ps) == 0 {
		ps = append(ps, Problem{Check: name, Message: strings.TrimSpace(stderr + "\n" + err.Error())})
	}
	return ps, nil
}

type module struct {
	dir  string   // absolute directory holding go.mod (or the repo root)
	pkgs []string // "./pkg/dir" relative to dir, one per affected package
}

// byModule groups the files' package directories by the Go module they
// belong to, so tools run inside each module.
func byModule(root string, files []string) []module {
	seen := map[string]map[string]bool{}
	var order []string
	for _, f := range files {
		dir := filepath.Dir(filepath.Join(root, filepath.FromSlash(f)))
		mod := moduleRoot(root, dir)
		if seen[mod] == nil {
			seen[mod] = map[string]bool{}
			order = append(order, mod)
		}
		r, err := filepath.Rel(mod, dir)
		if err != nil {
			continue
		}
		pkg := "./" + filepath.ToSlash(r)
		if r == "." {
			pkg = "."
		}
		seen[mod][pkg] = true
	}
	var out []module
	for _, mod := range order {
		var pkgs []string
		for p := range seen[mod] {
			pkgs = append(pkgs, p)
		}
		sort.Strings(pkgs)
		out = append(out, module{dir: mod, pkgs: pkgs})
	}
	return out
}

// moduleRoot walks up from dir to the nearest go.mod, stopping at root.
func moduleRoot(root, dir string) string {
	for d := dir; ; d = filepath.Dir(d) {
		if _, err := os.Stat(filepath.Join(d, "go.mod")); err == nil {
			return d
		}
		if d == root || filepath.Dir(d) == d || !strings.HasPrefix(d, root) {
			return root
		}
	}
}

func lint(ctx context.Context, root string, env []string, tool string, m module) ([]Problem, error) {
	args := append([]string{"run"}, m.pkgs...)
	stdout, stderr, err := runTool(ctx, m.dir, env, tool, args...)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	ps := parseLocated(root, "golangci-lint", rebase(m.dir, root, stdout))
	if err != nil && len(ps) == 0 {
		msg := strings.TrimSpace(stdout + "\n" + stderr)
		if msg == "" {
			msg = err.Error()
		}
		ps = append(ps, Problem{Check: "golangci-lint", Message: tail(msg, 60)})
	}
	return ps, nil
}

func goTest(ctx context.Context, root string, env []string, tool, dir string, pattern []string) (*Problem, error) {
	args := append([]string{"test"}, pattern...)
	stdout, stderr, err := runTool(ctx, dir, env, tool, args...)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err == nil {
		return nil, nil
	}
	where := rel(root, dir)
	msg := fmt.Sprintf("go test %s failed", strings.Join(pattern, " "))
	if where != "." {
		msg += " in " + where
	}
	return &Problem{Check: "go test", Message: msg + ":\n" + tail(strings.TrimSpace(stdout+"\n"+stderr), 80)}, nil
}

// located matches "path:line[:col]: message".
var located = regexp.MustCompile(`^(.+?\.go):(\d+)(?::\d+)?:\s*(.*)$`)

func parseLocated(root, check, out string) []Problem {
	var ps []Problem
	for _, l := range strings.Split(out, "\n") {
		m := located.FindStringSubmatch(strings.TrimSpace(l))
		if m == nil {
			continue
		}
		path := m[1]
		if filepath.IsAbs(path) {
			if r, err := filepath.Rel(root, path); err == nil {
				path = r
			}
		}
		n, _ := strconv.Atoi(m[2])
		ps = append(ps, Problem{Check: check, Path: filepath.ToSlash(path), Line: n, Message: m[3]})
	}
	return ps
}

// rebase rewrites paths that a tool printed relative to dir so they are
// relative to root.
func rebase(dir, root, out string) string {
	if dir == root {
		return out
	}
	prefix := rel(root, dir) + "/"
	var b strings.Builder
	for _, l := range strings.Split(out, "\n") {
		if located.MatchString(strings.TrimSpace(l)) && !filepath.IsAbs(strings.TrimSpace(l)) {
			l = prefix + strings.TrimSpace(l)
		}
		b.WriteString(l)
		b.WriteByte('\n')
	}
	return b.String()
}

func rel(root, dir string) string {
	r, err := filepath.Rel(root, dir)
	if err != nil {
		return dir
	}
	return filepath.ToSlash(r)
}

func tail(s string, lines int) string {
	l := strings.Split(s, "\n")
	if len(l) <= lines {
		return s
	}
	return "…\n" + strings.Join(l[len(l)-lines:], "\n")
}

func fromSlash(paths []string) []string {
	out := make([]string, len(paths))
	for i, p := range paths {
		out[i] = filepath.FromSlash(p)
	}
	return out
}

func runTool(ctx context.Context, dir string, env []string, tool string, args ...string) (string, string, error) {
	cmd := exec.CommandContext(ctx, tool, args...)
	cmd.Dir = dir
	cmd.Env = env
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return "", "", fmt.Errorf("running %s: %w", filepath.Base(tool), err)
	}
	return stdout.String(), stderr.String(), err
}

// extraDirs are where Go tools usually live. An app started from the Dock
// or Finder gets a minimal PATH that has none of them.
func extraDirs() []string {
	var dirs []string
	if gp := os.Getenv("GOPATH"); gp != "" {
		for _, p := range filepath.SplitList(gp) {
			dirs = append(dirs, filepath.Join(p, "bin"))
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, "go", "bin"), filepath.Join(home, ".local", "bin"))
	}
	dirs = append(dirs, "/usr/local/go/bin", "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin")
	return dirs
}

// toolEnv is the environment for tools: PATH extended with extraDirs so
// `go` (needed by golangci-lint and goimports) is found too.
func toolEnv() []string {
	path := os.Getenv("PATH")
	parts := filepath.SplitList(path)
	have := map[string]bool{}
	for _, p := range parts {
		have[p] = true
	}
	for _, d := range extraDirs() {
		if !have[d] {
			parts = append(parts, d)
			have[d] = true
		}
	}
	env := []string{}
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "PATH=") {
			env = append(env, e)
		}
	}
	return append(env, "PATH="+strings.Join(parts, string(os.PathListSeparator)))
}

// FindTool returns the full path of a tool from PATH or the usual Go tool
// directories, or "" when it isn't installed.
func FindTool(name string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	exe := name
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	for _, d := range extraDirs() {
		p := filepath.Join(d, exe)
		if st, err := os.Stat(p); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}
