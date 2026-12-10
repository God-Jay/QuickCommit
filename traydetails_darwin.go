package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static WKWebView* findWebView(NSView* view) {
	if ([view isKindOfClass:[WKWebView class]]) return (WKWebView*)view;
	for (NSView* sub in [view subviews]) {
		WKWebView* found = findWebView(sub);
		if (found != nil) return found;
	}
	return nil;
}

// Stops the window's webview painting its own opaque background.
static void clearWebviewBackground(NSWindow* window) {
	WKWebView* webView = findWebView([window contentView]);
	if (webView == nil) return;
	@try {
		[webView setValue:@NO forKey:@"drawsBackground"];
	} @catch (NSException* e) {
		NSLog(@"QuickCommit: could not make the webview transparent: %@", e.reason);
	}
}

static char noKeyFlag;
static IMP originalCanBecomeKey;
static IMP originalCanBecomeMain;

static BOOL canBecomeKey(id self, SEL _cmd) {
	if (objc_getAssociatedObject(self, &noKeyFlag)) return NO;
	return ((BOOL (*)(id, SEL))originalCanBecomeKey)(self, _cmd);
}

static BOOL canBecomeMain(id self, SEL _cmd) {
	if (objc_getAssociatedObject(self, &noKeyFlag)) return NO;
	return ((BOOL (*)(id, SEL))originalCanBecomeMain)(self, _cmd);
}

// overrideInClass makes cls's sel call fn, returning the implementation it
// had (possibly inherited). Only cls changes, never a superclass.
static IMP overrideInClass(Class cls, SEL sel, IMP fn) {
	Method m = class_getInstanceMethod(cls, sel);
	IMP original = method_getImplementation(m);
	if (!class_addMethod(cls, sel, fn, method_getTypeEncoding(m))) {
		original = method_setImplementation(m, fn); // cls defines it itself
	}
	return original;
}

// Makes the window refuse to become key or main, so clicking it leaves the
// focus where it is. The window is observed (KVO swaps its class for a
// generated subclass), so rather than giving it a class of its own, its
// real class asks a per-window flag; other windows of the class are
// unaffected.
static void preventKey(NSWindow* window) {
	static dispatch_once_t once;
	Class cls = [window class]; // the real class, not KVO's subclass
	dispatch_once(&once, ^{
		originalCanBecomeKey = overrideInClass(cls, @selector(canBecomeKeyWindow), (IMP)canBecomeKey);
		originalCanBecomeMain = overrideInClass(cls, @selector(canBecomeMainWindow), (IMP)canBecomeMain);
	});
	objc_setAssociatedObject(window, &noKeyFlag, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static void prepareDetailsWindow(void* window) {
	clearWebviewBackground((NSWindow*)window);
	preventKey((NSWindow*)window);
}

// Coordinates are Wails': points, Y down from the primary screen's top.
static CGFloat primaryHeight(void) {
	NSScreen* primary = [[NSScreen screens] firstObject];
	return primary ? [primary frame].size.height : 0;
}

static void setFrameTopLeft(void* window, int x, int y, int width, int height) {
	NSRect frame = NSMakeRect(x, primaryHeight() - y - height, width, height);
	[(NSWindow*)window setFrame:frame display:YES animate:NO];
}

static void mouseLocation(int* x, int* y) {
	NSPoint p = [NSEvent mouseLocation];
	*x = (int)p.x;
	*y = (int)(primaryHeight() - p.y);
}
*/
import "C"

import "github.com/wailsapp/wails/v3/pkg/application"

// prepareTrayDetailsWindow sets up the details window natively. Call it once
// the window exists.
//
// Its webview is made transparent: Wails does that only when built with the
// private_mac_apis tag, as there is no public WebKit API for it, and without
// it the webview paints white over the whole window. This sets the same
// (long-standing) drawsBackground property for this one window instead of
// changing how the whole app is built.
//
// And it can't become the key window, so a click on it doesn't take focus
// from the menu bar panel and close it.
func prepareTrayDetailsWindow(w *application.WebviewWindow) {
	application.InvokeSync(func() {
		if p := w.NativeWindow(); p != nil {
			C.prepareDetailsWindow(p)
		}
	})
}

// setWindowFrame moves and resizes a window at once, without the animation
// Wails' SetSize uses.
func setWindowFrame(w *application.WebviewWindow, r application.Rect) {
	application.InvokeSync(func() {
		if p := w.NativeWindow(); p != nil {
			C.setFrameTopLeft(p, C.int(r.X), C.int(r.Y), C.int(r.Width), C.int(r.Height))
		}
	})
}

// pointerPosition is where the mouse pointer is, in Wails' screen coordinates.
func pointerPosition() (x, y int) {
	var cx, cy C.int
	application.InvokeSync(func() { C.mouseLocation(&cx, &cy) })
	return int(cx), int(cy)
}
