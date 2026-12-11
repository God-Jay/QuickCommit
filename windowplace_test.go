package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestFitRect(t *testing.T) {
	// An external display to the right of a 1512×944 built-in one.
	area := application.Rect{X: 1512, Y: 25, Width: 2560, Height: 1415}
	for _, c := range []struct {
		name    string
		in, out application.Rect
	}{
		{"inside stays", application.Rect{X: 1800, Y: 200, Width: 1280, Height: 820}, application.Rect{X: 1800, Y: 200, Width: 1280, Height: 820}},
		{"off the right edge moves in", application.Rect{X: 3800, Y: 200, Width: 1280, Height: 820}, application.Rect{X: 2792, Y: 200, Width: 1280, Height: 820}},
		{"left of the area moves in", application.Rect{X: 100, Y: 0, Width: 1280, Height: 820}, application.Rect{X: 1512, Y: 25, Width: 1280, Height: 820}},
		{"too big shrinks", application.Rect{X: 1600, Y: 100, Width: 3000, Height: 2000}, application.Rect{X: 1512, Y: 25, Width: 2560, Height: 1415}},
	} {
		if got := fitRect(c.in, area); got != c.out {
			t.Errorf("%s: fitRect(%+v) = %+v, want %+v", c.name, c.in, got, c.out)
		}
	}
}

func TestWorkAreaFor(t *testing.T) {
	// A built-in display, and an external one above it (negative Y).
	builtIn := &application.Screen{ID: "1", WorkArea: application.Rect{X: 0, Y: 25, Width: 1512, Height: 919}}
	external := &application.Screen{ID: "2", WorkArea: application.Rect{X: -300, Y: -1415, Width: 2560, Height: 1415}}
	screens := []*application.Screen{builtIn, external}

	if a, ok := workAreaFor(application.Rect{X: 234, Y: -989, Width: 1280, Height: 820}, screens); !ok || a != external.WorkArea {
		t.Errorf("window on the external display: %+v %v", a, ok)
	}
	// Straddling both: the display with more of it wins.
	if a, ok := workAreaFor(application.Rect{X: 100, Y: -200, Width: 1280, Height: 820}, screens); !ok || a != builtIn.WorkArea {
		t.Errorf("window mostly on the built-in display: %+v %v", a, ok)
	}
	// The external display is gone: the place is not used.
	if _, ok := workAreaFor(application.Rect{X: 234, Y: -989, Width: 1280, Height: 820}, []*application.Screen{builtIn}); ok {
		t.Error("place on a missing display used")
	}
}

func TestDisplaySet(t *testing.T) {
	a := &application.Screen{ID: "1", Bounds: application.Rect{Width: 1512, Height: 982}}
	b := &application.Screen{ID: "2", Bounds: application.Rect{X: -300, Y: -1440, Width: 2560, Height: 1440}}
	if displaySet([]*application.Screen{a, b}) != displaySet([]*application.Screen{b, a}) {
		t.Error("display order changes the key")
	}
	if displaySet([]*application.Screen{a}) == displaySet([]*application.Screen{a, b}) {
		t.Error("docked and undocked share a key")
	}
}
