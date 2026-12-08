import { useEffect, useRef } from "react";
import { isMac } from "./util";

/**
 * Parses "mod+shift+k", "alt+mod+z", "ctrl+v", "f7", "shift+f7".
 * mod is ⌘ on macOS and Ctrl elsewhere; ctrl is always Control.
 */
export function matchHotkey(spec: string, e: KeyboardEvent): boolean {
  const parts = spec.toLowerCase().split("+");
  const key = parts.pop()!;
  const want = { meta: false, ctrl: false, alt: false, shift: false };
  for (const p of parts) {
    if (p === "mod") want[isMac ? "meta" : "ctrl"] = true;
    else if (p === "cmd" || p === "meta") want.meta = true;
    else if (p === "ctrl") want.ctrl = true;
    else if (p === "alt" || p === "opt") want.alt = true;
    else if (p === "shift") want.shift = true;
  }
  if (e.metaKey !== want.meta || e.ctrlKey !== want.ctrl || e.altKey !== want.alt || e.shiftKey !== want.shift) return false;
  // e.code survives Alt/Option, which changes e.key on macOS.
  const code = e.code.toLowerCase();
  if (key.length === 1 && /[a-z]/.test(key)) return code === `key${key}`;
  if (key.length === 1 && /[0-9]/.test(key)) return code === `digit${key}`;
  return e.key.toLowerCase() === key || code === key;
}

/** Human label for a hotkey spec: "⌥⌘K" on macOS, "Ctrl+Alt+K" elsewhere. */
export function hotkeyLabel(spec: string): string {
  const parts = spec.toLowerCase().split("+");
  const key = parts.pop()!.toUpperCase();
  if (isMac) {
    const sym: Record<string, string> = { ctrl: "⌃", alt: "⌥", opt: "⌥", shift: "⇧", mod: "⌘", cmd: "⌘", meta: "⌘" };
    const order = ["ctrl", "alt", "opt", "shift", "mod", "cmd", "meta"];
    return parts.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((p) => sym[p] ?? p).join("") + key;
  }
  return [...parts.map((p) => (p === "mod" ? "Ctrl" : p[0].toUpperCase() + p.slice(1))), key].join("+");
}

/**
 * Runs handler on the hotkey while enabled (use the tab's `active` flag).
 * Ignored while a dialog is open, so dialogs own the keyboard.
 */
export function useHotkey(spec: string | undefined, handler: (e: KeyboardEvent) => void, enabled = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!spec || !enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".dialog-backdrop")) return;
      if (matchHotkey(spec, e)) {
        e.preventDefault();
        ref.current(e);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spec, enabled]);
}
