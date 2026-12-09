package main

import (
	"fmt"
	"net/url"
	"path/filepath"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"quickcommit/internal/git"
)

const (
	mainWindowName = "main"
	trayWindowName = "tray"
)

// WindowService opens and focuses windows on behalf of the frontend.
type WindowService struct{ core *Core }

// OpenCommitDialog shows the modal-style commit window for a project
// (⌘K), reusing it if one is already open.
func (s *WindowService) OpenCommitDialog(root string) {
	openCommitDialog(root)
}

// ShowProject brings the main window forward on a project's tab ("" = home).
func (s *WindowService) ShowProject(root string) {
	if root != "" {
		s.core.OpenTab(root)
	}
	showMain()
	if root != "" {
		emit(EventOpenProject, RepoEvent{Root: root})
	}
	if w, ok := application.Get().Window.GetByName(trayWindowName); ok {
		w.Hide()
	}
}

// ChangesSpec is what a changes window shows: the changed files between two
// revisions and the diff of the selected one.
type ChangesSpec struct {
	Root    string                 `json:"root"`
	Title   string                 `json:"title"`
	Files   []git.CommitFileChange `json:"files"`
	From    string                 `json:"from"`    // left revision; "" for a root commit
	To      string                 `json:"to"`      // right revision, or WORKTREE
	Initial string                 `json:"initial"` // file selected first
}

var changesWindows = struct {
	sync.Mutex
	next  int
	specs map[string]ChangesSpec
}{specs: map[string]ChangesSpec{}}

// OpenChangesWindow shows changed files and their diffs in a window of its own.
func (s *WindowService) OpenChangesWindow(spec ChangesSpec) {
	changesWindows.Lock()
	changesWindows.next++
	id := fmt.Sprint(changesWindows.next)
	changesWindows.specs[id] = spec
	changesWindows.Unlock()

	title := spec.Title
	if base := filepath.Base(spec.Root); base != "" && base != "." {
		title += " — " + base
	}
	w := application.Get().Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "changes:" + id,
		Title:            title,
		Width:            1280,
		Height:           820,
		MinWidth:         640,
		MinHeight:        400,
		BackgroundColour: application.NewRGB(30, 31, 34),
		URL:              "/?view=changes&id=" + id,
	})
	w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
		changesWindows.Lock()
		delete(changesWindows.specs, id)
		changesWindows.Unlock()
	})
	w.Focus()
}

// ChangesWindowSpec returns what a changes window shows, nil once it is closed.
func (s *WindowService) ChangesWindowSpec(id string) *ChangesSpec {
	changesWindows.Lock()
	defer changesWindows.Unlock()
	spec, ok := changesWindows.specs[id]
	if !ok {
		return nil
	}
	return &spec
}

// Quit exits the app (from the menu bar panel).
func (s *WindowService) Quit() {
	application.Get().Quit()
}

func showMain() {
	app := application.Get()
	if w, ok := app.Window.GetByName(mainWindowName); ok {
		w.Show()
		w.UnMinimise()
		w.Focus()
	}
	app.Show()
}

func openCommitDialog(root string) *application.WebviewWindow {
	app := application.Get()
	name := "commit:" + root
	if w, ok := app.Window.GetByName(name); ok {
		w.Show()
		w.Focus()
		return nil
	}
	w := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             name,
		Title:            "Commit Changes — " + filepath.Base(root),
		Width:            1200,
		Height:           780,
		MinWidth:         760,
		MinHeight:        480,
		BackgroundColour: application.NewRGB(30, 31, 34),
		URL:              "/?view=commit&root=" + url.QueryEscape(root),
	})
	w.Focus()
	return w
}

func newMainWindow(app *application.App) *application.WebviewWindow {
	w := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             mainWindowName,
		Title:            "QuickCommit",
		Width:            1360,
		Height:           880,
		MinWidth:         900,
		MinHeight:        560,
		BackgroundColour: application.NewRGB(30, 31, 34),
		URL:              "/",
		// The app draws its own top bar (project, branch, actions) next to
		// the traffic lights, as GoLand does. The compact toolbar style gives
		// a 38pt title bar with the lights centred in it.
		Mac: application.MacWindow{
			TitleBar: application.MacTitleBar{
				AppearsTransparent:   true,
				HideTitle:            true,
				FullSizeContent:      true,
				UseToolbar:           true,
				HideToolbarSeparator: true,
				ToolbarStyle:         application.MacToolbarStyleUnifiedCompact,
			},
		},
	})
	// Closing the main window hides it; the app lives on in the menu bar.
	w.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		w.Hide()
		e.Cancel()
	})
	return w
}

func newTray(app *application.App, icon []byte) {
	panel := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:            trayWindowName,
		Width:           360,
		Height:          460,
		Frameless:       true,
		AlwaysOnTop:     true,
		Hidden:          true,
		DisableResize:   true,
		HideOnEscape:    true,
		HideOnFocusLost: true,
		URL:             "/?view=tray",
		Windows:         application.WindowsWindow{HiddenOnTaskbar: true},
	})
	panel.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		panel.Hide()
		e.Cancel()
	})

	menu := app.NewMenu()
	menu.Add("Open QuickCommit").OnClick(func(*application.Context) { showMain() })
	menu.AddSeparator()
	menu.Add("Quit QuickCommit").OnClick(func(*application.Context) { app.Quit() })

	tray := app.SystemTray.New()
	tray.SetTemplateIcon(icon)
	tray.SetTooltip("QuickCommit")
	tray.SetMenu(menu)
	tray.AttachWindow(panel).WindowOffset(4)
}
