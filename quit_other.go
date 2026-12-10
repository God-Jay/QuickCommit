//go:build !darwin

package main

// systemEndingSession is macOS only. Elsewhere the system ends the app
// without asking it first.
func systemEndingSession() bool { return false }
