import { Clipboard } from "@wailsio/runtime";
import type { LogFilter } from "../../../bindings/quickcommit/internal/git/models";
import { createStore } from "../../ui/store";
import { notify, notifyError } from "../../ui/toast";

export const ROW_HEIGHT = 24;
export const PAGE_SIZE = 500;
export const LANE_WIDTH = 14;

export const emptyFilter = (): LogFilter => ({
  branches: [],
  author: "",
  since: 0,
  until: 0,
  paths: [],
  text: "",
  regex: false,
  caseSensitive: false,
});

export function isDefaultFilter(f: LogFilter): boolean {
  return !(f.branches?.length || f.author || f.since || f.until || f.paths?.length || f.text);
}

/** One Log tab of the Git tool window. */
export interface LogTabState {
  id: string;
  filter: LogFilter;
}

/** "refs/heads/main" → "main", "refs/remotes/origin/x" → "origin/x". */
export function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes|tags)\//, "");
}

export function tabTitle(tab: LogTabState, index: number): string {
  if (index === 0) return "Log";
  const f = tab.filter;
  if (f.branches?.length) return f.branches.map(shortRef).join(", ");
  if (f.paths?.length) return f.paths.map((p) => p.slice(p.lastIndexOf("/") + 1) || p).join(", ");
  if (f.author) return f.author;
  if (f.text) return f.text;
  return `Log ${index + 1}`;
}

/** What log.show / commit.details asked for, picked up by the project's LogView. */
export interface ShowRequest {
  seq: number;
  hash?: string;
  branch?: string;
  path?: string;
}

export const showRequests = createStore<Record<string, ShowRequest>>({});
let seq = 1;

export function requestShow(root: string, opts: Omit<ShowRequest, "seq"> = {}) {
  showRequests.set((m) => ({ ...m, [root]: { ...opts, seq: seq++ } }));
}

export async function copyText(text: string, what = "Copied") {
  try {
    await Clipboard.SetText(text);
    notify({ kind: "success", title: what, message: text.length > 80 ? undefined : text });
  } catch (err) {
    try {
      await navigator.clipboard.writeText(text);
      notify({ kind: "success", title: what });
    } catch {
      notifyError("Could not copy", err);
    }
  }
}

export function shortHash(h: string): string {
  return h.slice(0, 8);
}

export function firstLine(msg: string): string {
  const i = msg.indexOf("\n");
  return i < 0 ? msg : msg.slice(0, i);
}
