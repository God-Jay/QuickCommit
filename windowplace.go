package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/project"
)

// Window placement, as JetBrains IDEs do it: a window opens where a window
// of its kind was last closed, on whichever display that was. With nothing
// remembered, or when that spot is on no display any more, it opens centred
// over the window it is opened from. Places are kept per set of displays,
// so docking and undocking a laptop each keep their own. They are saved
// next to the project list.

// windowPlaces is the saved places, loaded on first use.
var windowPlaces = &placeStore{}

type placeStore struct {
	mu     sync.Mutex
	loaded bool
	path   string
	places map[string]application.Rect // by "<kind>@<display set>"
}

func (p *placeStore) load() {
	if p.loaded {
		return
	}
	p.loaded = true
	p.places = map[string]application.Rect{}
	if path, err := project.DefaultPath(); err == nil {
		p.path = filepath.Join(filepath.Dir(path), "windows.json")
		if b, err := os.ReadFile(p.path); err == nil {
			_ = json.Unmarshal(b, &p.places)
		}
	}
}

func (p *placeStore) get(key string) (application.Rect, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.load()
	r, ok := p.places[key]
	return r, ok
}

func (p *placeStore) set(key string, r application.Rect) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.load()
	p.places[key] = r
	if p.path == "" {
		return
	}
	data, err := json.MarshalIndent(p.places, "", "  ")
	if err != nil {
		return
	}
	tmp := p.path + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil {
		_ = os.Rename(tmp, p.path)
	}
}

// displays returns the connected displays.
func displays() []*application.Screen {
	return application.Get().Screen.GetAll()
}

// displaySet names a set of displays: their ids and bounds, in a stable order.
func displaySet(screens []*application.Screen) string {
	parts := make([]string, 0, len(screens))
	for _, s := range screens {
		b := s.Bounds
		parts = append(parts, fmt.Sprintf("%s:%d,%d,%dx%d", s.ID, b.X, b.Y, b.Width, b.Height))
	}
	sort.Strings(parts)
	return strings.Join(parts, ";")
}

func placeKey(kind string, screens []*application.Screen) string {
	return kind + "@" + displaySet(screens)
}

// rememberPlace saves where w is now as the place for its kind.
func rememberPlace(kind string, w *application.WebviewWindow) {
	screens := displays()
	b := w.Bounds()
	if len(screens) == 0 || b.Width <= 0 || b.Height <= 0 {
		return
	}
	windowPlaces.set(placeKey(kind, screens), b)
}

// openerWindow is the window a new one is opened from: the focused window,
// or the main window when the focus is elsewhere (the menu bar panel, or
// another app).
func openerWindow() application.Window {
	app := application.Get()
	if w := app.Window.Current(); w != nil && w.Name() != trayWindowName {
		return w
	}
	if w, ok := app.Window.GetByName(mainWindowName); ok {
		return w
	}
	return nil
}

// placeWindow moves w (not yet shown) to its place for kind, as described
// above. width and height are the size to use when nothing is remembered.
// others are open windows of the same kind; a new one is moved down and to
// the right until it doesn't sit exactly on one of them.
func placeWindow(w *application.WebviewWindow, kind string, width, height int, others []*application.WebviewWindow) {
	screens := displays()
	var r application.Rect
	var area application.Rect
	placed := false
	if saved, ok := windowPlaces.get(placeKey(kind, screens)); ok {
		if a, ok := workAreaFor(saved, screens); ok {
			r, area, placed = saved, a, true
		}
	}
	if !placed {
		from := openerWindow()
		if from == nil {
			return
		}
		sc, err := from.GetScreen()
		if err != nil || sc == nil || sc.WorkArea.Width <= 0 {
			return
		}
		area = sc.WorkArea
		fb := from.Bounds()
		r = application.Rect{Width: width, Height: height}
		r.X = fb.X + (fb.Width-r.Width)/2
		r.Y = fb.Y + (fb.Height-r.Height)/2
	}
	w.SetBounds(fitRect(cascade(r, others), area))
}

// workAreaFor returns the work area of the display r is mostly on, or false
// when it overlaps none (that display is gone).
func workAreaFor(r application.Rect, screens []*application.Screen) (application.Rect, bool) {
	best, bestArea := application.Rect{}, 0
	for _, s := range screens {
		if a := overlap(r, s.WorkArea); a > bestArea {
			best, bestArea = s.WorkArea, a
		}
	}
	return best, bestArea > 0
}

func overlap(a, b application.Rect) int {
	w := min(a.X+a.Width, b.X+b.Width) - max(a.X, b.X)
	h := min(a.Y+a.Height, b.Y+b.Height) - max(a.Y, b.Y)
	if w <= 0 || h <= 0 {
		return 0
	}
	return w * h
}

// cascade steps r down and to the right past windows at exactly its spot.
func cascade(r application.Rect, others []*application.WebviewWindow) application.Rect {
	const step = 28
	taken := map[[2]int]bool{}
	for _, o := range others {
		if o != nil && o.IsVisible() {
			b := o.Bounds()
			taken[[2]int{b.X, b.Y}] = true
		}
	}
	for i := 0; i < 20 && taken[[2]int{r.X, r.Y}]; i++ {
		r.X += step
		r.Y += step
	}
	return r
}

// fitRect shrinks r to fit area and moves it inside.
func fitRect(r, area application.Rect) application.Rect {
	r.Width = min(r.Width, area.Width)
	r.Height = min(r.Height, area.Height)
	r.X = max(area.X, min(r.X, area.X+area.Width-r.Width))
	r.Y = max(area.Y, min(r.Y, area.Y+area.Height-r.Height))
	return r
}
