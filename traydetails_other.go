//go:build !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// The details window is macOS only; these are never reached elsewhere.

func prepareTrayDetailsWindow(*application.WebviewWindow) {}

func setWindowFrame(w *application.WebviewWindow, r application.Rect) { w.SetBounds(r) }

func pointerPosition() (x, y int) { return 0, 0 }
