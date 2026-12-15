package main

import (
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The app lives in the menu bar: only Quit there (the panel's Quit, or the
// icon's menu) ends it. Any other request to quit (⌘Q, the app menu, the
// Dock) closes the main window instead, as its close button does. Logging
// out, restarting or shutting down still quits.

var quitRequested atomic.Bool

// quitApp ends the app: the menu bar's Quit.
func quitApp() {
	quitRequested.Store(true)
	application.Get().Quit()
}

// shouldQuit is the app's ShouldQuit: whether a request to quit goes ahead.
// It runs on the main thread.
func shouldQuit() bool {
	if quitRequested.Load() || systemEndingSession() {
		return true
	}
	application.InvokeAsync(func() {
		if w, ok := application.Get().Window.GetByName(mainWindowName); ok {
			w.Hide()
		}
		updateDockIcon(nil)
	})
	return false
}
