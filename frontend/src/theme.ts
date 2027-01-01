import { useSyncExternalStore } from "react";
import { SettingsService } from "../bindings/quickcommit";

// The page's colours follow <html data-theme>, not the prefers-color-scheme
// media query, so a switch shows the moment it is asked for instead of after
// macOS has changed the app's appearance. The backend still sets that
// appearance (window chrome, native menus), and the media query, which
// reports it, is what data-theme follows otherwise: at start, when the system
// switches by itself, and in the other windows.

export type Theme = "light" | "dark";

const query = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
// Asked for here and not yet reported by the media query.
let pending: Theme | null = null;

const reported = (): Theme => (query.matches ? "dark" : "light");
const wanted = (): Theme => pending ?? reported();

/** The theme the page shows now. */
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

const canFade = () => !!document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches;

function show(theme: Theme, fade: boolean) {
  if (theme === document.documentElement.dataset.theme) return;
  const apply = () => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    listeners.forEach((fn) => fn());
  };
  // A crossfade (style.css, ::view-transition) instead of a flash. The new
  // side is live, so what redraws a moment later (Monaco) fades in too.
  if (fade && canFade()) document.startViewTransition(apply);
  else apply();
}

show(wanted(), false); // before the first paint
query.addEventListener("change", () => {
  if (pending === reported()) pending = null;
  show(wanted(), true);
});

/** Switches to theme at once and saves it; the appearance follows. */
export function switchTheme(theme: Theme, save = () => SettingsService.SetTheme(theme)): Promise<unknown> {
  pending = theme === reported() ? null : theme;
  show(theme, true);
  return save().catch((err) => {
    pending = null;
    show(wanted(), true);
    throw err;
  });
}

/** Saves "follow the system"; the page follows when the appearance changes. */
export function followSystem(save: () => Promise<unknown>): Promise<unknown> {
  pending = null;
  return save();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Whether the page is dark now, kept current. */
export function useDark(): boolean {
  return useSyncExternalStore(subscribe, () => currentTheme() === "dark");
}
