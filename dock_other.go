//go:build !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

var dockFollowsWindows bool

// updateDockIcon is macOS only: elsewhere the taskbar shows open windows by itself.
func updateDockIcon(application.Window) {}
