// The Local Changes time filter: show only files changed on disk (modified,
// created or deleted) after a chosen moment, so they can be committed at once.
import { useState } from "react";
import type { Change } from "../../../bindings/quickcommit/internal/git/models";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { Dialog, openDialog } from "../../ui/Dialog";
import { createStore } from "../../ui/store";

/** Unix milliseconds; changes at or after it are shown. null: no filter. */
export type Since = number | null;

const sinceStores = new Map<string, ReturnType<typeof createStore<Since>>>();

function sinceStore(root: string) {
  let s = sinceStores.get(root);
  if (!s) {
    s = createStore<Since>(null);
    sinceStores.set(root, s);
  }
  return s;
}

/**
 * A project's time filter, one setting for the window: Local Changes and the
 * Project view show and change the same one. It lasts until the app quits.
 */
export function useSince(root: string): [Since, (s: Since) => void] {
  const store = sinceStore(root);
  return [store.use(), store.set];
}

export function changedSince(changes: Change[], since: Since): Change[] {
  if (since === null) return changes;
  // A change without a known time is hidden: it can't be shown to be recent.
  return changes.filter((c) => (c.time ?? 0) >= since);
}

/** "14:30" today, "Dec 9, 14:30" this year, else with the year. */
export function formatSince(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `today ${time}`;
  const date = d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
  return `${date}, ${time}`;
}

const MINUTE = 60_000;

/** The preset moments, worked out when chosen (they don't move afterwards). */
export const SINCE_PRESETS: { label: string; short: string; at: () => number }[] = [
  { label: "Changed in the Last 15 Minutes", short: "15 min", at: () => Date.now() - 15 * MINUTE },
  { label: "Changed in the Last Hour", short: "1 hour", at: () => Date.now() - 60 * MINUTE },
  { label: "Changed in the Last 4 Hours", short: "4 hours", at: () => Date.now() - 240 * MINUTE },
  {
    label: "Changed Today",
    short: "Today",
    at: () => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    },
  },
];

/** The filter's menu, under the toolbar button. */
export function showTimeFilterMenu(anchor: HTMLElement, since: Since, set: (s: Since) => void) {
  const r = anchor.getBoundingClientRect();
  const items: MenuItem[] = [
    { label: `${since === null ? "✓ " : ""}All Changes`, onClick: () => set(null) },
    { separator: true },
    ...SINCE_PRESETS.map((p) => ({ label: p.label, onClick: () => set(p.at()) })),
    { separator: true },
    {
      label: "Changed Since…",
      onClick: async () => {
        const picked = await pickSince(since ?? Date.now() - 60 * MINUTE);
        if (picked !== undefined) set(picked);
      },
    },
  ];
  showContextMenu({ clientX: r.left, clientY: r.bottom + 2 }, items);
}

/** "YYYY-MM-DDTHH:mm" in local time, for <input type="datetime-local">. */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function pickSince(initial: number): Promise<number | undefined> {
  return openDialog<number>((close) => <SinceDialog initial={initial} onDone={close} />);
}

function SinceDialog({ initial, onDone }: { initial: number; onDone: (v?: number) => void }) {
  const [value, setValue] = useState(() => toLocalInput(initial));
  const ms = value ? new Date(value).getTime() : NaN;
  const valid = Number.isFinite(ms);
  const submit = () => valid && onDone(ms);
  return (
    <Dialog
      title="Show Changes Since"
      onClose={() => onDone(undefined)}
      width={380}
      footer={
        <>
          <button onClick={() => onDone(undefined)}>Cancel</button>
          <button className="primary" disabled={!valid} onClick={submit}>
            Show
          </button>
        </>
      }
    >
      <label className="field">
        <span>Files modified, created or deleted after</span>
        <input
          className="input"
          type="datetime-local"
          value={value}
          max={toLocalInput(Date.now())}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
          data-autofocus
        />
      </label>
    </Dialog>
  );
}
