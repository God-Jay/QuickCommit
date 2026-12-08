import { useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";
import { SettingsService } from "../bindings/quickcommit";
import type { Settings } from "../bindings/quickcommit/internal/settings/models";
import { SettingsChanged } from "../bindings/events";

let cached: Settings | null = null;

/** The user's settings, kept current when they change in any window. */
export function useSettings(): Settings | null {
  const [s, setS] = useState<Settings | null>(cached);
  useEffect(() => {
    SettingsService.Get().then((v) => {
      cached = v;
      setS(v);
    });
    return Events.On(SettingsChanged, (ev) => {
      cached = ev.data;
      setS(ev.data);
    });
  }, []);
  return s;
}

export async function getSettings(): Promise<Settings> {
  if (!cached) cached = await SettingsService.Get();
  return cached;
}
