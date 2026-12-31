package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"quickcommit/internal/project"
	"quickcommit/internal/settings"
)

func TestAddPlainFolder(t *testing.T) {
	ctx := context.Background()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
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
	s := &ProjectService{core: NewCore(store, prefs)}
	defer s.core.Stop()

	// Not a repository: said so, nothing added or made.
	got, err := s.add(ctx, dir)
	if err != nil || got != (Chosen{NotRepo: dir}) || len(store.List()) != 0 {
		t.Fatalf("add: %+v %v, projects %v", got, err, store.List())
	}
	if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
		t.Fatal("add made a repository")
	}
	// Any other failure is an error.
	if got, err := s.add(ctx, filepath.Join(dir, "missing")); err == nil {
		t.Fatalf("missing folder: %+v", got)
	}

	// From the command line: kept until the window takes it, once.
	_, err = s.core.AddProject(ctx, dir)
	s.core.OpenFailed(dir, err)
	if f := s.TakeOpenFailure(); f == nil || f.Path != dir || !f.NotRepo {
		t.Fatalf("open failure: %+v", f)
	}
	if f := s.TakeOpenFailure(); f != nil {
		t.Fatalf("taken twice: %+v", f)
	}

	root, err := s.Init(ctx, dir)
	if err != nil || root != dir || !store.Has(dir) {
		t.Fatalf("init: %q %v", root, err)
	}
	if sum := s.Summary(ctx, dir); sum.Error != "" || sum.LastCommit != nil {
		t.Fatalf("summary of the new repository: %+v", sum)
	}
}
