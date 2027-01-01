package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

// 0 follows the system, 1 is light, 2 is dark. Every window and its web
// view inherit the app's appearance, so prefers-color-scheme follows it.
static void setAppAppearance(int mode) {
	NSAppearance* a = nil;
	if (mode == 1) a = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
	if (mode == 2) a = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
	[[NSApplication sharedApplication] setAppearance:a];
}
*/
import "C"

import "github.com/wailsapp/wails/v3/pkg/application"

// applyTheme sets the app's appearance: "light", "dark", or "" for the system's.
func applyTheme(theme string) {
	mode := 0
	switch theme {
	case "light":
		mode = 1
	case "dark":
		mode = 2
	}
	application.InvokeAsync(func() { C.setAppAppearance(C.int(mode)) })
}
