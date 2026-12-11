package main

import (
	"context"
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/project"
	"quickcommit/internal/settings"
)

func TestTerminalDir(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "a", "b"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "a", "f.txt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	cases := []struct{ path, want string }{
		{"", root},
		{"a", filepath.Join(root, "a")},
		{"a/b", filepath.Join(root, "a", "b")},
		{"a/f.txt", filepath.Join(root, "a")},           // a file: its folder
		{"a/b/gone.txt", filepath.Join(root, "a", "b")}, // deleted: the folder above
		{"x/y/gone.txt", root},                          // its folders are gone too
	}
	for _, c := range cases {
		got, err := terminalDir(root, c.path)
		if err != nil || got != c.want {
			t.Errorf("terminalDir(%q) = %q, %v; want %q", c.path, got, err, c.want)
		}
	}
	if _, err := terminalDir(root, "../outside"); err == nil {
		t.Error("terminalDir(../outside): want an error")
	}
}

// eventWindow records the events sent to it. Only EmitEvent is implemented.
type eventWindow struct {
	application.Window
	mu     sync.Mutex
	output map[string]*strings.Builder
	exits  chan TerminalExit
	acks   func(id string, n int)
}

func (w *eventWindow) EmitEvent(name string, data ...any) bool {
	switch ev := data[0].(type) {
	case TerminalOutput:
		b, _ := base64.StdEncoding.DecodeString(ev.Data)
		w.mu.Lock()
		if w.output[ev.ID] == nil {
			w.output[ev.ID] = &strings.Builder{}
		}
		w.output[ev.ID].Write(b)
		w.mu.Unlock()
		w.acks(ev.ID, len(b))
	case TerminalExit:
		w.exits <- ev
	}
	return true
}

func (w *eventWindow) text(id string) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.output[id] == nil {
		return ""
	}
	return w.output[id].String()
}

func TestTerminalSession(t *testing.T) {
	// A plain shell, so the test doesn't depend on the user's shell setup.
	t.Setenv("SHELL", "/bin/sh")
	dir := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v\n%s", err, out)
	}
	if err := os.Mkdir(filepath.Join(dir, "sub-folder"), 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := project.Open(filepath.Join(t.TempDir(), "projects.json"))
	if err != nil {
		t.Fatal(err)
	}
	prefs, err := settings.Open(filepath.Join(t.TempDir(), "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	core := NewCore(store, prefs)
	root, err := core.AddProject(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	s := NewTerminalService(core)
	defer s.CloseAll()
	w := &eventWindow{output: map[string]*strings.Builder{}, exits: make(chan TerminalExit, 4), acks: s.Ack}
	ctx := context.WithValue(context.Background(), application.WindowKey, application.Window(w))

	// A file opens its folder; the shell's exit code comes back.
	got, err := s.Start(ctx, "t1", root, "sub-folder/missing.txt", 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(got) != "sub-folder" {
		t.Errorf("Start opened %q, want sub-folder", got)
	}
	if _, err := s.Start(ctx, "t1", root, "", 80, 24); err == nil {
		t.Error("a second session with the same id: want an error")
	}
	if err := s.Write("t1", "echo cwd=$(basename \"$(pwd)\"); exit 3\n"); err != nil {
		t.Fatal(err)
	}
	select {
	case ex := <-w.exits:
		if ex.ID != "t1" || ex.Code != 3 {
			t.Errorf("exit = %+v, want t1 with code 3", ex)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("the shell didn't exit; output so far:\n%s", w.text("t1"))
	}
	if out := w.text("t1"); !strings.Contains(out, "cwd=sub-folder") {
		t.Errorf("output doesn't show the shell in sub-folder:\n%s", out)
	}
	if s.session("t1") != nil {
		t.Error("the ended session is still listed")
	}

	// Close hangs up a running shell.
	if _, err := s.Start(ctx, "t2", root, "", 80, 24); err != nil {
		t.Fatal(err)
	}
	if err := s.Resize("t2", 120, 40); err != nil {
		t.Errorf("resize: %v", err)
	}
	s.Close("t2")
	select {
	case ex := <-w.exits:
		if ex.ID != "t2" {
			t.Errorf("exit = %+v, want t2", ex)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Close didn't end the shell")
	}
}
