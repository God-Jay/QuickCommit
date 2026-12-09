package main

import (
	"net/url"
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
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
