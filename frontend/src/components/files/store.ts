/**
 * Per-project state of the Project tool window. It lives outside React
 * because the tool window unmounts when another left tool window is shown,
 * and because file.open can arrive before it was ever shown.
 */
import { useEffect, useState } from "react";
import { FilesService, GitService } from "../../../bindings/quickcommit";
import type { Change, ProjectFiles, Status } from "../../../bindings/quickcommit/internal/git/models";
import { runAction } from "../../actions";
import { createStore } from "../../ui/store";
import { useRepoChanged } from "../../api";

export interface ViewerTab {
  /** `${rev}:${path}`; rev is WORKTREE for the file on disk. */
  key: string;
  path: string;
  /** A revision to show instead of the file on disk (Annotate Previous Revision). */
  rev?: string;
  annotate: boolean;
  /** Files with a preview (hasPreview): text, preview, or both side by side (the last view chosen when it opened). */
  view?: ViewMode;
}

export type ViewMode = "text" | "split" | "preview";

export function isMarkdown(path: string) {
  return /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path);
}

/** Text files that also render: Markdown and SVG. */
export function hasPreview(path: string) {
  return isMarkdown(path) || /\.svg$/i.test(path);
}

// ---- text, preview or both ----------------------------------------------------
const MD_VIEW_KEY = "qc.hf.markdownView";
const mdView = createStore<ViewMode>(
  (() => {
    try {
      const v = JSON.parse(localStorage.getItem(MD_VIEW_KEY) ?? '"split"');
      return v === "text" || v === "preview" ? v : "split";
    } catch {
      return "split";
    }
  })(),
);

/** The view of a tab with a preview: its own, set when it opened. */
export function viewMode(tab: ViewerTab): ViewMode {
  return tab.view ?? mdView.get();
}

/** Sets a tab's view; with remember, files with a preview opened later start with it too. */
export function setViewMode(root: string, key: string, view: ViewMode, remember = true) {
  filesStore(root).set((s) => ({ ...s, tabs: s.tabs.map((t) => (t.key === key ? { ...t, view } : t)) }));
  if (!remember) return;
  mdView.set(view);
  try {
    localStorage.setItem(MD_VIEW_KEY, JSON.stringify(view));
  } catch {
    // storage unavailable: keep it for this session
  }
}

export interface FilesState {
  tabs: ViewerTab[];
  active: string | null;
  /** Scroll the viewer of tab `key` to `line`; nonce makes repeats count. */
  reveal: { key: string; line: number; nonce: number } | null;
  /** Selected row in the tree (the lead one of a multiple selection), and directories expanded there. */
  treeSelected: string | null;
  /** Rows selected with ⌘/Shift-click or Shift+arrows; only counts while it holds treeSelected (see treeSelection). */
  treeMulti: string[];
  expanded: Set<string>;
  /** Bumped when the tree should scroll to treeSelected. */
  treeRevealNonce: number;
}

const WORKTREE = "WORKTREE";

export function tabKey(path: string, rev?: string) {
  return `${rev || WORKTREE}:${path}`;
}

const stores = new Map<string, ReturnType<typeof createStore<FilesState>>>();

export function filesStore(root: string) {
  let s = stores.get(root);
  if (!s) {
    s = createStore<FilesState>({ tabs: [], active: null, reveal: null, treeSelected: null, treeMulti: [], expanded: new Set([""]), treeRevealNonce: 0 });
    stores.set(root, s);
  }
  return s;
}

/**
 * The paths selected in the tree. Selecting a path elsewhere (file.open)
 * only sets treeSelected: one outside treeMulti drops the multiple selection.
 */
export function treeSelection(s: FilesState): string[] {
  if (s.treeSelected === null) return [];
  return s.treeMulti.includes(s.treeSelected) ? s.treeMulti : [s.treeSelected];
}

let nonce = 1;

export interface OpenOptions {
  line?: number;
  rev?: string;
  /** true: turn annotations on; false: leave as they are. */
  annotate?: boolean;
}

/** Opens (or focuses) a viewer tab and optionally reveals a line. */
export function openViewerTab(root: string, path: string, o: OpenOptions = {}) {
  const key = tabKey(path, o.rev);
  filesStore(root).set((s) => {
    const existing = s.tabs.find((t) => t.key === key);
    // A line to reveal or annotations need the text: a preview alone gets the text beside it.
    const needText = !!o.line || !!o.annotate;
    const tabs = existing
      ? s.tabs.map((t) => (t.key === key ? withText({ ...t, annotate: t.annotate || !!o.annotate }, needText) : t))
      : [...s.tabs, withText({ key, path, rev: o.rev, annotate: !!o.annotate, view: hasPreview(path) ? mdView.get() : undefined }, needText)];
    const expanded = new Set(s.expanded);
    if (!o.rev) for (const d of parentDirs(path)) expanded.add(d);
    return {
      ...s,
      tabs,
      active: key,
      reveal: o.line ? { key, line: o.line, nonce: nonce++ } : s.reveal,
      treeSelected: o.rev ? s.treeSelected : path,
      expanded,
      treeRevealNonce: o.rev ? s.treeRevealNonce : s.treeRevealNonce + 1,
    };
  });
  if (!o.rev) addRecent(root, path);
}

/** openViewerTab, then brings the open files up (the Project tool window, or the editor alone while its tree is hidden). */
export function showInViewer(root: string, path: string, o: OpenOptions = {}) {
  openViewerTab(root, path, o);
  runAction("editor.show", root);
}

export function closeViewerTabs(root: string, keys: string[]) {
  const drop = new Set(keys);
  filesStore(root).set((s) => {
    const idx = s.tabs.findIndex((t) => t.key === s.active);
    const tabs = s.tabs.filter((t) => !drop.has(t.key));
    let active = s.active;
    if (active && drop.has(active)) {
      // Like an IDE: move to the neighbour of the closed tab.
      const rest = s.tabs.slice(0, idx).filter((t) => !drop.has(t.key));
      active = rest.length > 0 ? rest[rest.length - 1].key : (tabs[0]?.key ?? null);
    }
    return { ...s, tabs, active };
  });
}

export function setAnnotate(root: string, key: string, on: boolean) {
  filesStore(root).set((s) => ({ ...s, tabs: s.tabs.map((t) => (t.key === key ? withText({ ...t, annotate: on }, on) : t)) }));
}

function withText(t: ViewerTab, needText: boolean): ViewerTab {
  return needText && t.view === "preview" ? { ...t, view: "split" } : t;
}

/** "a/b/c.txt" → ["", "a", "a/b"]. */
/** Every directory of the project, for Expand All. */
export function allDirs(list: FileList): Set<string> {
  const out = new Set<string>([""]);
  for (const p of [...(list.files.files ?? []), ...(list.files.submodules ?? [])]) {
    for (const d of parentDirs(p)) out.add(d);
  }
  return out;
}

/** Expand All / Collapse All of the Project tree. */
export const EXPAND_ALL_KEY = "mod+=";
export const COLLAPSE_ALL_KEY = "mod+-";

export function parentDirs(path: string): string[] {
  const out = [""];
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

// ---- recent files ---------------------------------------------------------

const RECENT_MAX = 50;
const recentKey = (root: string) => `qc.recentFiles:${root}`;

export function recentFiles(root: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(recentKey(root)) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function addRecent(root: string, path: string) {
  const list = [path, ...recentFiles(root).filter((p) => p !== path)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(recentKey(root), JSON.stringify(list));
  } catch {
    // storage unavailable
  }
}

// ---- "." folders --------------------------------------------------------
const DOT_DIRS_KEY = "qc.hf.showDotDirs";
const dotDirs = createStore<boolean>(
  (() => {
    try {
      return JSON.parse(localStorage.getItem(DOT_DIRS_KEY) ?? "true") !== false;
    } catch {
      return true;
    }
  })(),
);
/**
 * Whether the Project view shows folders named ".…", ignored ones included
 * (.idea, .vscode…), for every project. Those holding tracked files (.github)
 * show either way. Changing it reloads the file lists.
 */
export function useShowDotDirs(): [boolean, (on: boolean) => void] {
  return [dotDirs.use(), setShowDotDirs];
}
export function setShowDotDirs(on: boolean) {
  if (dotDirs.get() === on) return;
  dotDirs.set(on);
  try {
    localStorage.setItem(DOT_DIRS_KEY, JSON.stringify(on));
  } catch {
    // storage unavailable: keep it for this session
  }
  for (const root of lists.keys()) loadFileList(root).catch(() => undefined);
}

// ---- file list with statuses ---------------------------------------------

export interface FileList {
  files: ProjectFiles;
  status: Map<string, Status>;
  /** The change of each changed file (for Show Diff: renames keep their old path). */
  changes: Map<string, Change>;
  /** Paths of changed files' parent directories, to tint them in the tree. */
  changedDirs: Set<string>;
}

const lists = new Map<string, ReturnType<typeof createStore<FileList | null>>>();
const loading = new Map<string, Promise<FileList | null>>();
const again = new Set<string>();

function listStore(root: string) {
  let s = lists.get(root);
  if (!s) {
    s = createStore<FileList | null>(null);
    lists.set(root, s);
  }
  return s;
}

function sameList(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Reloads the file list and statuses (one load at a time per project). */
export function loadFileList(root: string): Promise<FileList | null> {
  const running = loading.get(root);
  if (running) {
    // Something changed while loading: load once more afterwards.
    again.add(root);
    return running;
  }
  const p = (async () => {
    try {
      const [files, snap] = await Promise.all([FilesService.ListFiles(root, dotDirs.get()), GitService.Snapshot(root)]);
      if (!files) return null;
      const status = new Map<string, Status>();
      const changes = new Map<string, Change>();
      const changedDirs = new Set<string>();
      for (const c of snap?.changes ?? []) {
        status.set(c.path, c.status);
        changes.set(c.path, c);
        for (const d of parentDirs(c.path)) changedDirs.add(d);
      }
      // Keep the old file list object when nothing was added or removed, so
      // the tree (memoized on it) isn't rebuilt on every change event.
      const prev = listStore(root).get()?.files;
      const next = {
        files: files.files ?? [],
        submodules: files.submodules ?? [],
        ignoredDirs: files.ignoredDirs ?? [],
        ignoredTruncated: files.ignoredTruncated,
        trackedDotDirs: files.trackedDotDirs ?? [],
      };
      const same =
        prev &&
        sameList(prev.files ?? [], next.files) &&
        sameList(prev.submodules ?? [], next.submodules) &&
        sameList(prev.ignoredDirs ?? [], next.ignoredDirs) &&
        sameList(prev.trackedDotDirs ?? [], next.trackedDotDirs) &&
        prev.ignoredTruncated === next.ignoredTruncated;
      const list: FileList = { files: same ? prev : next, status, changes, changedDirs };
      listStore(root).set(list);
      return list;
    } finally {
      loading.delete(root);
      if (again.delete(root)) loadFileList(root).catch(() => undefined);
    }
  })();
  loading.set(root, p);
  return p;
}

/** The project's files, loaded on first use and kept current while mounted. */
export function useFileList(root: string): { list: FileList | null; error: string | null; reload: () => void } {
  const list = listStore(root).use();
  const [error, setError] = useState<string | null>(null);
  const reload = () => {
    loadFileList(root)
      .then(() => setError(null))
      .catch((err) => setError(err instanceof Error ? err.message : String(err?.message ?? err)));
  };
  useEffect(reload, [root]);
  useRepoChanged(root, reload);
  return { list, error, reload };
}

/** The selected text of each project's visible viewer, to seed Find in Files. */
export const viewerSelection = new Map<string, () => string>();

/** The current list, loading it if needed (for popups opened by hotkey). */
export async function getFileList(root: string): Promise<FileList | null> {
  return listStore(root).get() ?? (await loadFileList(root));
}
