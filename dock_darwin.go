package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

// A window counts while it is on screen or minimised to the Dock.
static bool windowIsOpen(void* window) {
	NSWindow* w = (NSWindow*)window;
	return [w isVisible] || [w isMiniaturized];
}

// The Dock icon (and the app's menus and place in ⌘Tab) come with the
// regular activation policy; an accessory app has only its menu bar icon.
static void setDockIconShown(bool shown) {
	NSApplicationActivationPolicy want = shown ? NSApplicationActivationPolicyRegular : NSApplicationActivationPolicyAccessory;
	if ([NSApp activationPolicy] == want) return;
	[NSApp setActivationPolicy:want];
	// Back in the Dock, the app is brought forward with the window it shows,
	// so its menus take over the menu bar.
	if (!shown) return;
	if (@available(macOS 14, *)) [NSApp activate];
	else [NSApp activateIgnoringOtherApps:YES];
}
*/
import "C"

import "github.com/wailsapp/wails/v3/pkg/application"

// dockFollowsWindows is set by the full app. The commit-only dialog keeps
// its Dock icon and quits when closed.
var dockFollowsWindows bool

// updateDockIcon shows the app in the Dock while one of its windows is open
// (the main window, a commit or changes window, minimised ones too), and
// takes it out once only the menu bar icon is left. closing is a window
// being closed, still on screen; nil if none.
func updateDockIcon(closing application.Window) {
	if !dockFollowsWindows {
		return
	}
	application.InvokeAsync(func() {
		open := false
		for _, w := range application.Get().Window.GetAll() {
			if w == closing {
				continue
			}
			switch w.Name() {
			case trayWindowName, trayDetailsWindowName:
				continue // they belong to the menu bar icon
			}
			if p := w.NativeWindow(); p != nil && bool(C.windowIsOpen(p)) {
				open = true
				break
			}
		}
		C.setDockIconShown(C.bool(open))
	})
}
