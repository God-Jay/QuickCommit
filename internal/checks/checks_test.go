package checks

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"quickcommit/internal/settings"
)

func writeFile(t *testing.T, dir, name, content string) {
	t.Helper()
	p := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func testModule(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	writeFile(t, dir, "go.mod", "module example.com/m\n\ngo 1.21\n")
	writeFile(t, dir, "good.go", "package m\n\nfunc Good() int { return 1 }\n")
	writeFile(t, dir, "sub/bad.go", "package sub\n\nfunc  Bad( ) int {\nreturn 2}\n")
	writeFile(t, dir, "notes.txt", "not go\n")
	return dir
}

func TestEnabled(t *testing.T) {
	if Enabled(settings.Checks{}) || Enabled(settings.Checks{GoTest: "  "}) {
		t.Error("nothing is enabled")
	}
	if !Enabled(settings.Checks{Gofmt: true}) || !Enabled(settings.Checks{GoTest: "./..."}) {
		t.Error("enabled checks not seen")
	}
}

func TestGofmt(t *testing.T) {
	if FindTool("gofmt") == "" {
		t.Skip("gofmt not installed")
	}
	dir := testModule(t)
	var steps []string
	res, err := Run(context.Background(), dir, []string{"good.go", "sub/bad.go", "notes.txt", "deleted.go"}, settings.Checks{Gofmt: true}, func(s string) { steps = append(steps, s) })
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Problems) != 1 || res.Problems[0].Path != "sub/bad.go" || res.Problems[0].Check != "gofmt" {
		t.Fatalf("problems = %+v", res.Problems)
	}
	if len(steps) == 0 || len(res.Ran) != 1 {
		t.Errorf("steps = %v ran = %v", steps, res.Ran)
	}

	// Only the selected files are checked.
	res, err = Run(context.Background(), dir, []string{"good.go"}, settings.Checks{Gofmt: true}, nil)
	if err != nil || len(res.Problems) != 0 {
		t.Fatalf("good only: %+v %v", res, err)
	}

	// A syntax error is reported with its line.
	writeFile(t, dir, "broken.go", "package m\n\nfunc {\n")
	res, err = Run(context.Background(), dir, []string{"broken.go"}, settings.Checks{Gofmt: true}, nil)
	if err != nil || len(res.Problems) == 0 || res.Problems[0].Path != "broken.go" || res.Problems[0].Line != 3 {
		t.Fatalf("broken: %+v %v", res, err)
	}
}

func TestGoTest(t *testing.T) {
	if FindTool("go") == "" {
		t.Skip("go not installed")
	}
	dir := testModule(t)
	writeFile(t, dir, "good_test.go", "package m\n\nimport \"testing\"\n\nfunc TestGood(t *testing.T) {\n\tif Good() != 2 {\n\t\tt.Fatal(\"want two\")\n\t}\n}\n")
	res, err := Run(context.Background(), dir, []string{"good.go"}, settings.Checks{GoTest: "."}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Problems) != 1 || res.Problems[0].Check != "go test" || !strings.Contains(res.Problems[0].Message, "want two") {
		t.Fatalf("problems = %+v", res.Problems)
	}

	writeFile(t, dir, "good.go", "package m\n\nfunc Good() int { return 2 }\n")
	res, err = Run(context.Background(), dir, []string{"good.go"}, settings.Checks{GoTest: "."}, nil)
	if err != nil || len(res.Problems) != 0 {
		t.Fatalf("passing: %+v %v", res, err)
	}

	// No Go files selected: nothing runs.
	res, err = Run(context.Background(), dir, []string{"notes.txt"}, settings.Checks{GoTest: "."}, nil)
	if err != nil || len(res.Ran) != 0 {
		t.Fatalf("no go files: %+v %v", res, err)
	}
}

func TestByModule(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "go.mod", "module a\n")
	writeFile(t, dir, "tools/go.mod", "module b\n")
	got := byModule(dir, []string{"x.go", "p/y.go", "p/z.go", "tools/cmd/t.go"})
	if len(got) != 2 || got[0].dir != dir || strings.Join(got[0].pkgs, ",") != ".,./p" || got[1].dir != filepath.Join(dir, "tools") || strings.Join(got[1].pkgs, ",") != "./cmd" {
		t.Fatalf("modules = %+v", got)
	}
}

func TestParseLocated(t *testing.T) {
	out := "sub/a.go:12:5: ineffectual assignment (ineffassign)\nsomething else\n/abs/root/b.go:3: msg\n"
	ps := parseLocated("/abs/root", "golangci-lint", out)
	if len(ps) != 2 || ps[0].Path != "sub/a.go" || ps[0].Line != 12 || ps[1].Path != "b.go" || ps[1].Line != 3 {
		t.Fatalf("problems = %+v", ps)
	}
}
