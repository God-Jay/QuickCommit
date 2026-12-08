/**
 * Per-project tabs of the History tool window, kept outside React so they
 * survive the tool window being hidden.
 */
import { FilesService } from "../../../bindings/quickcommit";
import { runAction } from "../../actions";
import { createStore } from "../../ui/store";
import { notifyError } from "../../ui/toast";

export interface HistoryTab {
  id: string;
  kind: "file" | "dir" | "lines";
  path: string;
  /** Lines of the working-tree file, for kind "lines". */
  start?: number;
  end?: number;
}

export interface HistoryState {
  tabs: HistoryTab[];
  active: string | null;
}

const stores = new Map<string, ReturnType<typeof createStore<HistoryState>>>();

export function historyStore(root: string) {
  let s = stores.get(root);
  if (!s) {
    s = createStore<HistoryState>({ tabs: [], active: null });
    stores.set(root, s);
  }
  return s;
}

const MAX_TABS = 12;

function addTab(root: string, tab: HistoryTab) {
  historyStore(root).set((s) => {
    const tabs = s.tabs.some((t) => t.id === tab.id) ? s.tabs : [...s.tabs, tab].slice(-MAX_TABS);
    return { tabs, active: tab.id };
  });
  runAction("toolwindow.show", root, "history");
}

/** Show History for a file or directory ("" for the whole project). */
export async function showHistory(root: string, path: string) {
  try {
    const isDir = await FilesService.IsDirectory(root, path);
    addTab(root, { id: `${isDir ? "dir" : "file"}:${path}`, kind: isDir ? "dir" : "file", path });
  } catch (err) {
    notifyError("Show History failed", err);
  }
}

/** Show History for Selection: lines start..end of the working-tree file. */
export function showLineHistory(root: string, path: string, start: number, end: number) {
  if (start > end) [start, end] = [end, start];
  addTab(root, { id: `lines:${path}:${start}-${end}`, kind: "lines", path, start, end });
}

export function closeHistoryTab(root: string, id: string) {
  historyStore(root).set((s) => {
    const i = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    const active = s.active === id ? (tabs[Math.max(0, i - 1)]?.id ?? null) : s.active;
    return { tabs, active };
  });
}
