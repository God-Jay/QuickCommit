//go:build !darwin

package main

// applyTheme is macOS only for now: elsewhere the windows follow the system.
func applyTheme(string) {}
