package main

import (
	"context"
	"fmt"
	"net/url"
	"path/filepath"
	"sync"
	"time"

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
	// The main window switches to the tab; Root "" is Home.
	emit(EventOpenProject, RepoEvent{Root: root})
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

// EventShowChanges asks the main window to show changes in a dialog (a
// changes window moved back into it).
const EventShowChanges = "changes:show"

func init() {
	application.RegisterEvent[ChangesSpec](EventShowChanges)
}

// Changes windows. A new webview takes a moment to load the app before it
// can show anything, so one changes window is kept loaded and hidden (the
// spare): opening changes hands it the spec and shows it at once, and a new
// spare is loaded in the background.
var changesWindows = struct {
	sync.Mutex
	next  int
	specs map[string]ChangesSpec                // by changes id
	wins  map[string]*application.WebviewWindow // by changes id
	spare *spareWindow                          // nil until prepared
}{specs: map[string]ChangesSpec{}, wins: map[string]*application.WebviewWindow{}}

type spareWindow struct {
	w      *application.WebviewWindow // nil while it is being created
	token  string
	id     *string     // the changes id it is given, for its closing hook
	ready  int         // WaitForChanges calls waiting: its page is loaded
	assign chan string // the changes id it is given
}

const (
	changesWidth  = 1280
	changesHeight = 820
	changesKind   = "changes" // for windowPlaces
)

func changesTitle(spec ChangesSpec) string {
	if base := filepath.Base(spec.Root); base != "" && base != "." {
		return spec.Title + " — " + base
	}
	return spec.Title
}

// newChangesWindow creates a hidden changes window for the URL; *id is set
// once it shows changes. Call it without holding changesWindows: creating a
// window waits for the main thread, where the closing hooks take that lock.
func newChangesWindow(name, title, url string, id *string) *application.WebviewWindow {
	w := application.Get().Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             name,
		Title:            title,
		Width:            changesWidth,
		Height:           changesHeight,
		MinWidth:         640,
		MinHeight:        400,
		Hidden:           true,
		BackgroundColour: application.NewRGB(30, 31, 34),
		URL:              url,
	})
	w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
		changesWindows.Lock()
		shown := *id != ""
		changesWindows.Unlock()
		// Outside the lock: reading the bounds waits for the main thread.
		if shown {
			rememberPlace(changesKind, w)
			updateDockIcon(w)
		}
		changesWindows.Lock()
		defer changesWindows.Unlock()
		if *id != "" {
			delete(changesWindows.specs, *id)
			delete(changesWindows.wins, *id)
		}
		if sp := changesWindows.spare; sp != nil && sp.w == w {
			changesWindows.spare = nil
		}
	})
	return w
}

// PrepareChangesWindow loads the hidden spare changes window, if there is
// none, so that the next changes open without delay.
func (s *WindowService) PrepareChangesWindow() {
	prepareSpare()
}

func prepareSpare() {
	changesWindows.Lock()
	if changesWindows.spare != nil {
		changesWindows.Unlock()
		return
	}
	changesWindows.next++
	sp := &spareWindow{token: fmt.Sprint(changesWindows.next), id: new(string), assign: make(chan string, 1)}
	changesWindows.spare = sp
	changesWindows.Unlock()

	w := newChangesWindow("changes-spare:"+sp.token, "Changes", "/?view=changes&spare="+sp.token, sp.id)
	changesWindows.Lock()
	sp.w = w
	changesWindows.Unlock()
}

// WaitForChanges is called by the spare window once loaded: it returns the
// changes id to show when the window is given some, or "" if it closes first.
func (s *WindowService) WaitForChanges(ctx context.Context, token string) string {
	changesWindows.Lock()
	sp := changesWindows.spare
	if sp == nil || sp.token != token {
		changesWindows.Unlock()
		return ""
	}
	sp.ready++
	changesWindows.Unlock()
	defer func() {
		changesWindows.Lock()
		sp.ready--
		changesWindows.Unlock()
	}()
	select {
	case id := <-sp.assign:
		// A page that waited more than once (a reload) gets the id on every
		// call it still has waiting.
		sp.assign <- id
		return id
	case <-ctx.Done():
		return ""
	}
}

// OpenChangesWindow shows changed files and their diffs in a window of its
// own: the spare one if it is loaded, else a new one. It opens where one was
// last closed (see placeWindow).
func (s *WindowService) OpenChangesWindow(spec ChangesSpec) {
	changesWindows.Lock()
	changesWindows.next++
	id := fmt.Sprint(changesWindows.next)
	changesWindows.specs[id] = spec
	sp := changesWindows.spare
	var w *application.WebviewWindow
	if sp != nil && sp.ready > 0 && sp.w != nil {
		changesWindows.spare = nil
		*sp.id = id
		w = sp.w
		changesWindows.wins[id] = w
		sp.assign <- id
	}
	var others []*application.WebviewWindow
	for oid, o := range changesWindows.wins {
		if oid != id {
			others = append(others, o)
		}
	}
	changesWindows.Unlock()

	if w != nil {
		w.SetTitle(changesTitle(spec))
	} else {
		idp := id
		w = newChangesWindow("changes:"+id, changesTitle(spec), "/?view=changes&id="+id, &idp)
		changesWindows.Lock()
		changesWindows.wins[id] = w
		changesWindows.Unlock()
	}
	placeWindow(w, changesKind, changesWidth, changesHeight, others)
	w.Show()
	w.Focus()
	updateDockIcon(nil)

	// Load the next spare while the user looks at this one.
	go func() {
		time.Sleep(time.Second)
		prepareSpare()
	}()
}

// DockChangesWindow moves a changes window into the main window: the main
// window shows the same changes in a dialog, with path selected, and the
// changes window closes.
func (s *WindowService) DockChangesWindow(id, path string) {
	changesWindows.Lock()
	spec, ok := changesWindows.specs[id]
	w := changesWindows.wins[id]
	changesWindows.Unlock()
	if !ok {
		return
	}
	spec.Initial = path
	showMain()
	emit(EventShowChanges, spec)
	if w != nil {
		w.Close()
	}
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

// Bounds for the menu bar panel's height; the panel asks for the height of
// its content (SetTrayHeight), and scrolls past the most it asks for.
const (
	trayMinHeight = 120
	trayMaxHeight = 640
)

// SetTrayHeight fits the menu bar panel to its content. The top edge stays
// where it is, under the menu bar; while hidden, the next click places the
// panel at its new size.
func (s *WindowService) SetTrayHeight(height int) {
	w, ok := application.Get().Window.GetByName(trayWindowName)
	if !ok {
		return
	}
	panel, ok := w.(*application.WebviewWindow)
	if !ok {
		return
	}
	height = max(trayMinHeight, min(height, trayMaxHeight))
	b := panel.Bounds()
	if b.Height == height {
		return
	}
	b.Height = height
	setWindowFrame(panel, b)
}

// Quit exits the app (from the menu bar panel).
func (s *WindowService) Quit() {
	quitApp()
}

func showMain() {
	app := application.Get()
	if w, ok := app.Window.GetByName(mainWindowName); ok {
		w.Show()
		w.UnMinimise()
		w.Focus()
	}
	updateDockIcon(nil)
	// App.Show calls AppKit directly (unlike window methods, it doesn't hop to
	// the main thread); from a binding call's goroutine that traps.
	application.InvokeAsync(app.Show)
}

func openCommitDialog(root string) *application.WebviewWindow {
	app := application.Get()
	name := "commit:" + root
	if w, ok := app.Window.GetByName(name); ok {
		w.Show()
		w.Focus()
		updateDockIcon(nil)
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
	w.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) { updateDockIcon(w) })
	w.Focus()
	updateDockIcon(nil)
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
	// Closing the main window hides it; the app lives on in the menu bar,
	// and leaves the Dock once no other window is open.
	w.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		w.Hide()
		e.Cancel()
		updateDockIcon(nil)
	})
	return w
}

// trayCollectionBehavior lets the menu bar panel and its details show in
// whatever Space is current, over a full-screen app too, as menu bar extras
// do. Without it they belong to the desktop Space they were made in, and
// clicking the icon from a full-screen app showed them only there.
const trayCollectionBehavior = application.MacWindowCollectionBehaviorCanJoinAllSpaces |
	application.MacWindowCollectionBehaviorFullScreenAuxiliary |
	application.MacWindowCollectionBehaviorTransient |
	application.MacWindowCollectionBehaviorIgnoresCycle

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
		// A non-activating panel, as menu bar extras use: it takes keyboard
		// focus and hover without activating the app. A normal window
		// relies on the app being activated when the icon is clicked, which
		// macOS doesn't always do (from an external display, the panel
		// showed without focus until clicked).
		Mac: application.MacWindow{
			WindowClass:        application.MacWindowClassPanel,
			PanelPreferences:   application.MacPanelPreferences{NonActivating: true},
			CollectionBehavior: trayCollectionBehavior,
		},
	})
	panel.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		panel.Hide()
		e.Cancel()
	})
	newTrayDetails(app, panel)

	menu := app.NewMenu()
	menu.Add("Open QuickCommit").OnClick(func(*application.Context) { showMain() })
	menu.AddSeparator()
	menu.Add("Quit QuickCommit").OnClick(func(*application.Context) { quitApp() })

	tray := app.SystemTray.New()
	tray.SetTemplateIcon(icon)
	tray.SetTooltip("QuickCommit")
	tray.SetMenu(menu)
	tray.AttachWindow(panel).WindowOffset(4)
}
