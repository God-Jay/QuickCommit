package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework CoreServices
#import <Cocoa/Cocoa.h>
#import <CoreServices/CoreServices.h>

// Whether the quit being handled comes from logging out, restarting or
// shutting down: the quit Apple Event then says why (kAEQuitReason).
static bool endingSession(void) {
	NSAppleEventDescriptor* event = [[NSAppleEventManager sharedAppleEventManager] currentAppleEvent];
	if (event == nil) return false;
	NSAppleEventDescriptor* why = [event attributeDescriptorForKeyword:kAEQuitReason];
	if (why == nil) return false;
	OSType reason = [why typeCodeValue];
	return reason == kAELogOut || reason == kAEReallyLogOut ||
		reason == kAEShowRestartDialog || reason == kAERestart ||
		reason == kAEShowShutdownDialog || reason == kAEShutDown;
}
*/
import "C"

// systemEndingSession reports whether macOS asks the app to quit because the
// user is logging out, restarting or shutting down. Call it on the main
// thread, while the quit request is being handled.
func systemEndingSession() bool { return bool(C.endingSession()) }
