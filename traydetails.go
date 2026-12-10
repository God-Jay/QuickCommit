package main

import (
	"runtime"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// The details window shows more about the project under the pointer in the
// menu bar panel, beside the panel, the way iStat Menus shows a module's
// details. It is macOS only.
//
// It is a non-activating NSPanel that can't become the key window, so neither
// showing it nor clicking it takes focus from the menu bar panel (which hides
// when it loses focus). A window that isn't key gets no mouse-move events, so
// the backend follows the pointer itself while the details show: they stay
// while the pointer is on the project's row or on the details, and hide
// shortly after it leaves both.
//
// The window is sized to the page's card plus a clear margin for its shadow
// (but none to speak of on the panel's side); the page and the window are
// transparent around the card.

const (
	trayDetailsWindowName = "tray-details"
	// EventTrayDetails tells the details window which project to show, and
	// the menu bar panel when the details hide (an empty Root).
	EventTrayDetails = "tray:details"

	trayDetailsCard   = 320 // card width; keep in step with .tray-details-card
	trayDetailsMargin = 8   // clear space around the card for its shadow; keep in step with the CSS
	trayDetailsGap    = 3   // between the card and the panel; keep in step with the CSS
	trayDetailsRowLip = 6   // the card's top sits this far above the row's top

	// trayDetailsGrace is how long the pointer may be off both the row and
	// the details before they hide: enough to cross from one to the other.
	trayDetailsGrace = 200 * time.Millisecond
	trayDetailsPoll  = 40 * time.Millisecond
)

// TrayDetailsRequest is the project the details window should show.
type TrayDetailsRequest struct {
	Root string `json:"root"`
	// Side is where the details are: "left" or "right" of the panel. The
	// window's margin on the panel's side is only trayDetailsGap, so that it
	// ends where the panel begins rather than covering its edge.
	Side string `json:"side"`
}

func init() {
	application.RegisterEvent[TrayDetailsRequest](EventTrayDetails)
}

var trayDetails struct {
	sync.Mutex
	panel *application.WebviewWindow
	win   *application.WebviewWindow // nil where there is no details window

	root  string // the project asked for; "" when hidden
	onRow bool   // the pointer is on that project's row in the panel
	rowY  int    // the row's top, in screen coordinates
	right bool   // the details are right of the panel: no room on its left
	card  application.Rect
	gen   int // bumped on every hide, so a pointer tracker knows to stop

	prepare sync.Once // native set-up, once the window exists
}

func newTrayDetails(app *application.App, panel *application.WebviewWindow) {
	if runtime.GOOS != "darwin" {
		return
	}
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:           trayDetailsWindowName,
		Width:          trayDetailsCard + trayDetailsMargin + trayDetailsGap,
		Height:         400,
		Frameless:      true,
		Hidden:         true,
		DisableResize:  true,
		BackgroundType: application.BackgroundTypeTransparent,
		URL:            "/?view=tray-details",
		Mac: application.MacWindow{
			Backdrop:      application.MacBackdropTransparent,
			DisableShadow: true, // the page draws the card's shadow
			// A truly borderless window. The default frameless window keeps
			// AppKit's titled frame for its rounded corners, and that frame
			// paints an opaque background over the whole window.
			CornerType:         application.MacWindowCornerTypeSquare,
			WindowLevel:        application.MacWindowLevelPopUpMenu,
			WindowClass:        application.MacWindowClassPanel,
			CollectionBehavior: trayCollectionBehavior,
			PanelPreferences: application.MacPanelPreferences{
				NonActivating: true,
			},
		},
	})
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		win.Hide()
		e.Cancel()
	})
	hide := func(*application.WindowEvent) { hideTrayDetails() }
	panel.OnWindowEvent(events.Common.WindowHide, hide)
	panel.OnWindowEvent(events.Common.WindowLostFocus, hide)

	trayDetails.Lock()
	trayDetails.panel, trayDetails.win = panel, win
	trayDetails.Unlock()
}

// TrayDetails asks the details window to show a project beside the menu bar
// panel: the pointer is on its row, whose top in the panel is top. The window
// shows itself (ShowTrayDetails) once it has drawn the project.
func (s *WindowService) TrayDetails(root string, top int) {
	trayDetails.Lock()
	panel, win := trayDetails.panel, trayDetails.win
	trayDetails.Unlock()
	if win == nil || root == "" || !panel.IsVisible() {
		return
	}
	pb := panel.Bounds()
	right := false
	if scr, err := panel.GetScreen(); err == nil && scr != nil {
		right = pb.X-trayDetailsGap-trayDetailsCard < scr.WorkArea.X
	}
	side := "left"
	if right {
		side = "right"
	}

	trayDetails.Lock()
	trayDetails.root = root
	trayDetails.onRow = true
	trayDetails.rowY = pb.Y + top
	trayDetails.right = right
	trayDetails.Unlock()
	emit(EventTrayDetails, TrayDetailsRequest{Root: root, Side: side})
}

// LeaveTrayDetails is called when the pointer leaves a project's row. The
// details stay if it goes on to them.
func (s *WindowService) LeaveTrayDetails() {
	trayDetails.Lock()
	trayDetails.onRow = false
	trayDetails.Unlock()
}

// ShowTrayDetails is called by the details window whenever it has drawn root,
// with the height of its card: it fits the window to the card beside the
// panel and shows it, if that project is still the one asked for.
func (s *WindowService) ShowTrayDetails(root string, height int) {
	trayDetails.Lock()
	panel, win, want, rowY, right := trayDetails.panel, trayDetails.win, trayDetails.root, trayDetails.rowY, trayDetails.right
	trayDetails.Unlock()
	if win == nil || root == "" || root != want || height <= 0 || !panel.IsVisible() {
		return
	}
	trayDetails.prepare.Do(func() { prepareTrayDetailsWindow(win) })

	// The window: the card, trayDetailsMargin around it, except
	// trayDetailsGap on the panel's side.
	pb := panel.Bounds()
	frame := application.Rect{
		X:      pb.X - trayDetailsGap - trayDetailsCard - trayDetailsMargin,
		Y:      rowY - trayDetailsRowLip - trayDetailsMargin,
		Width:  trayDetailsCard + trayDetailsMargin + trayDetailsGap,
		Height: height + 2*trayDetailsMargin,
	}
	cardX := frame.X + trayDetailsMargin
	if right {
		frame.X = pb.X + pb.Width
		cardX = frame.X + trayDetailsGap
	}
	if scr, err := panel.GetScreen(); err == nil && scr != nil {
		wa := scr.WorkArea
		frame.Y = max(wa.Y, min(frame.Y, wa.Y+wa.Height-frame.Height))
	}
	card := application.Rect{X: cardX, Y: frame.Y + trayDetailsMargin, Width: trayDetailsCard, Height: height}

	visible := win.IsVisible()
	trayDetails.Lock()
	// Hidden or moved on meanwhile; or the pointer left the row before the
	// details were ready.
	if trayDetails.root != root || (!visible && !trayDetails.onRow) {
		trayDetails.Unlock()
		return
	}
	trayDetails.card = card
	gen := trayDetails.gen
	trayDetails.Unlock()

	setWindowFrame(win, frame)
	if !visible {
		win.Show()
		go trackTrayDetailsPointer(gen)
	}
}

// HideTrayDetails hides the details window.
func (s *WindowService) HideTrayDetails() {
	hideTrayDetails()
}

func hideTrayDetails() { hideTrayDetailsAt(-1) }

// hideTrayDetailsAt hides the details if they are still showing generation
// gen (any, for -1).
func hideTrayDetailsAt(gen int) {
	trayDetails.Lock()
	if gen >= 0 && trayDetails.gen != gen {
		trayDetails.Unlock()
		return
	}
	win, was := trayDetails.win, trayDetails.root
	trayDetails.root = ""
	trayDetails.onRow = false
	trayDetails.gen++
	trayDetails.Unlock()
	if win != nil && win.IsVisible() {
		win.Hide()
	}
	if was != "" {
		emit(EventTrayDetails, TrayDetailsRequest{})
	}
}

// trackTrayDetailsPointer hides the details once the pointer has been off
// both the row and the details for trayDetailsGrace. It stops when they
// hide for another reason.
func trackTrayDetailsPointer(gen int) {
	t := time.NewTicker(trayDetailsPoll)
	defer t.Stop()
	var away time.Time // when the pointer left; zero while it is on the row or the details
	for range t.C {
		trayDetails.Lock()
		current, onRow, card := trayDetails.gen == gen, trayDetails.onRow, trayDetails.card
		trayDetails.Unlock()
		if !current {
			return
		}
		x, y := pointerPosition()
		inCard := x >= card.X && x < card.X+card.Width && y >= card.Y && y < card.Y+card.Height
		switch {
		case onRow || inCard:
			away = time.Time{}
		case away.IsZero():
			away = time.Now()
		case time.Since(away) >= trayDetailsGrace:
			hideTrayDetailsAt(gen)
			return
		}
	}
}
