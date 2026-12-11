import { useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";
import { SettingsService } from "../bindings/quickcommit";
import type { Settings } from "../bindings/quickcommit/internal/settings/models";
import { SettingsChanged } from "../bindings/events";

let cached: Settings | null = null;
const listeners = new Set<(s: Settings) => void>();

// Keep the cache current for the life of the window, whoever reads it: the
// backend sends the saved settings to every window after a change.
Events.On(SettingsChanged, (ev) => {
  if (!ev.data) return;
  cached = ev.data;
  listeners.forEach((fn) => fn(ev.data));
});

/** The user's settings, kept current when they change in any window. */
export function useSettings(): Settings | null {
  const [s, setS] = useState<Settings | null>(cached);
  useEffect(() => {
    listeners.add(setS);
    getSettings().then(setS);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}

/** The user's settings, as of the last save in any window. */
export async function getSettings(): Promise<Settings> {
  if (!cached) cached = await SettingsService.Get();
  return cached;
}
