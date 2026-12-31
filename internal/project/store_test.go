package project

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestStore(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "projects.json")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if added, err := s.Add("/a", "a"); !added || err != nil {
		t.Fatalf("add a: %v %v", added, err)
	}
	if added, _ := s.Add("/a", "a"); added {
		t.Fatal("duplicate added")
	}
	s.Add("/b", "b")
	if err := s.SetTabs([]string{"/b", "/unknown", "/a", "/b"}, "/a"); err != nil {
		t.Fatal(err)
	}

	// Reload from disk.
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.List(); len(got) != 2 || got[0].Root != "/a" || got[1].Root != "/b" {
		t.Fatalf("projects = %+v", got)
	}
	open, active := s.Tabs()
	if !reflect.DeepEqual(open, []string{"/b", "/a"}) || active != "/a" {
		t.Fatalf("tabs = %v %q", open, active)
	}

	// Reorder: unknown roots are ignored, missing ones go last; it persists.
	s.Add("/c", "c")
	if err := s.SetOrder([]string{"/c", "/unknown", "/b"}); err != nil {
		t.Fatal(err)
	}
	if s, err = Open(path); err != nil {
		t.Fatal(err)
	}
	var order []string
	for _, p := range s.List() {
		order = append(order, p.Root)
	}
	if !reflect.DeepEqual(order, []string{"/c", "/b", "/a"}) {
		t.Fatalf("order = %v", order)
	}

	if err := s.Remove("/a"); err != nil {
		t.Fatal(err)
	}
	open, active = s.Tabs()
	if s.Has("/a") || !reflect.DeepEqual(open, []string{"/b"}) || active != "" {
		t.Fatalf("after remove: has=%v tabs=%v active=%q", s.Has("/a"), open, active)
	}
}

func TestInMenuBar(t *testing.T) {
	path := filepath.Join(t.TempDir(), "projects.json")
	// A list saved before the setting existed: its projects show.
	if err := os.WriteFile(path, []byte(`{"projects":[{"root":"/a","name":"a","addedAt":1}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s.Add("/b", "b")
	if !s.InMenuBar("/a") || !s.InMenuBar("/b") || s.InMenuBar("/unknown") {
		t.Fatal("projects should show by default, unknown ones not")
	}
	if err := s.SetInMenuBar("/a", false); err != nil {
		t.Fatal(err)
	}
	if err := s.SetInMenuBar("/unknown", false); err != nil {
		t.Fatal(err)
	}
	s.SetOrder([]string{"/b", "/a"}) // the setting goes with the project

	if s, err = Open(path); err != nil {
		t.Fatal(err)
	}
	if s.InMenuBar("/a") || !s.InMenuBar("/b") {
		t.Fatalf("after reload: a=%v b=%v, want false true", s.InMenuBar("/a"), s.InMenuBar("/b"))
	}
	if err := s.SetInMenuBar("/a", true); err != nil || !s.InMenuBar("/a") {
		t.Fatalf("not shown again: %v", err)
	}
}
