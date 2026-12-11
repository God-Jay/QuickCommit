import { useEffect, useMemo, useRef } from "react";
import { Chevron } from "../../icons";
import { FileIcon, FolderIcon } from "../FileTypeIcon";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { compareWithBranch, compareWithClipboard, compareWithRevision, copyText, joinPath, openInTerminal, reveal, revealLabel, terminalLabel, openCompareBranches } from "./dialogs";
import { allDirs, COLLAPSE_ALL_KEY, EXPAND_ALL_KEY, filesStore, loadFileList, openViewerTab, type FileList } from "./store";
import { hotkeyLabel, matchHotkey } from "../../hotkeys";
import { ChangesService } from "../../../bindings/quickcommit";
import { Status } from "../../../bindings/quickcommit/internal/git/models";
import { confirm } from "../../ui/confirm";
import { notifyError } from "../../ui/toast";
import { refreshChanges } from "../changes/actions";
import { showDiffDialog } from "../changes/dialogs";
import { showHistory } from "../history/store";
import { SubmoduleIcon } from "./icons";
import { VirtualList, type VirtualListHandle } from "./VirtualList";

const ROW = 22;
const NONE: string[] = [];
const ADD_KEY = "alt+mod+a";
const DIFF_KEY = "mod+d";
type IgnoreFile = ".gitignore" | ".git/info/exclude";

interface DirNode {
  name: string;
  path: string;
  dirs: DirNode[];
  files: { name: string; path: string; submodule: boolean }[];
}

const cmp = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

function buildDirTree(files: string[], submodules: string[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], files: [] };
  const dirs = new Map<string, DirNode>([["", root]]);
  const dirOf = (path: string): DirNode => {
    let d = dirs.get(path);
    if (d) return d;
    const slash = path.lastIndexOf("/");
    const parent = dirOf(slash < 0 ? "" : path.slice(0, slash));
    d = { name: path.slice(slash + 1), path, dirs: [], files: [] };
    parent.dirs.push(d);
    dirs.set(path, d);
    return d;
  };
  const add = (path: string, submodule: boolean) => {
    const slash = path.lastIndexOf("/");
    dirOf(slash < 0 ? "" : path.slice(0, slash)).files.push({ name: path.slice(slash + 1), path, submodule });
  };
  for (const f of files) add(f, false);
  for (const s of submodules) add(s, true);
  const sort = (d: DirNode) => {
    d.dirs.sort((a, b) => cmp(a.name, b.name));
    d.files.sort((a, b) => cmp(a.name, b.name));
    d.dirs.forEach(sort);
  };
  sort(root);
  return root;
}

export interface TreeRow {
  kind: "root" | "dir" | "file" | "submodule";
  path: string;
  name: string;
  depth: number;
  parent: string | null;
  hasChildren: boolean;
}

/**
 * True when a path is in, or is, a folder whose name starts with "." that
 * holds no tracked files: the folders hidden while "." folders are hidden.
 */
export function inHiddenDotDir(path: string, isDir: boolean, trackedDotDirs: string[]): boolean {
  const parts = path.split("/");
  if (!isDir) parts.pop();
  return parts.some((p, i) => p.startsWith(".") && !trackedDotDirs.includes(parts.slice(0, i + 1).join("/")));
}

function flatten(root: DirNode, rootName: string, expanded: Set<string>, showDotDirs: boolean, trackedDotDirs: string[]): TreeRow[] {
  const tracked = new Set(trackedDotDirs);
  const rows: TreeRow[] = [{ kind: "root", path: "", name: rootName, depth: 0, parent: null, hasChildren: true }];
  const walk = (d: DirNode, depth: number) => {
    if (!expanded.has(d.path)) return;
    for (const sub of d.dirs) {
      if (!showDotDirs && sub.name.startsWith(".") && !tracked.has(sub.path)) continue;
      rows.push({ kind: "dir", path: sub.path, name: sub.name, depth, parent: d.path, hasChildren: true });
      walk(sub, depth + 1);
    }
    for (const f of d.files) rows.push({ kind: f.submodule ? "submodule" : "file", path: f.path, name: f.name, depth, parent: d.path, hasChildren: false });
  };
  walk(root, 1);
  return rows;
}

interface Props {
  root: string;
  rootName: string;
  list: FileList;
  selected: string | null;
  expanded: Set<string>;
  revealNonce: number;
  dark: boolean;
  /** Show folders whose name starts with "." (and what is in them); those holding tracked files always show. */
  showDotDirs: boolean;
}

/** The Project view: tracked and unignored files, coloured by status, virtualized. */
export function FileTree({ root, rootName, list, selected, expanded, revealNonce, dark, showDotDirs }: Props) {
  const tree = useMemo(() => buildDirTree(list.files.files ?? [], list.files.submodules ?? []), [list.files]);
  const listed = useMemo(() => new Set(list.files.files ?? []), [list.files]);
  const trackedDotDirs = list.files.trackedDotDirs ?? NONE;
  const rows = useMemo(() => flatten(tree, rootName, expanded, showDotDirs, trackedDotDirs), [tree, rootName, expanded, showDotDirs, trackedDotDirs]);
  const vl = useRef<VirtualListHandle>(null);
  const ignoredDirs = list.files.ignoredDirs ?? [];
  const isIgnored = (path: string) => ignoredDirs.some((d) => path === d || path.startsWith(`${d}/`));
  const selIndex = rows.findIndex((r) => r.path === selected);
  const store = filesStore(root);

  // Scroll to the selection when something asked for it (file.open, Select Opened File).
  const lastNonce = useRef(revealNonce);
  useEffect(() => {
    if (revealNonce !== lastNonce.current && selIndex >= 0) {
      lastNonce.current = revealNonce;
      vl.current?.scrollToIndex(selIndex, true);
    }
  }, [revealNonce, selIndex]);

  const select = (path: string) => store.set((s) => ({ ...s, treeSelected: path }));
  const setExpanded = (path: string, open: boolean) =>
    store.set((s) => {
      const next = new Set(s.expanded);
      if (open) next.add(path);
      else next.delete(path);
      return { ...s, expanded: next };
    });
  const open = (row: TreeRow) => {
    if (row.kind === "file") openViewerTab(root, row.path);
    else if (row.hasChildren) setExpanded(row.path, !expanded.has(row.path));
  };

  // ---- git commands -------------------------------------------------------
  /** Unversioned files at or under a row, among those the tree lists (with a time filter, only the files it shows). */
  const untrackedUnder = (row: TreeRow): string[] => {
    if (row.kind === "file") return list.status.get(row.path) === Status.StatusUntracked ? [row.path] : [];
    if (row.kind === "submodule") return [];
    const prefix = row.path ? `${row.path}/` : "";
    const out: string[] = [];
    for (const [p, st] of list.status) if (st === Status.StatusUntracked && p.startsWith(prefix) && listed.has(p)) out.push(p);
    return out.sort(cmp);
  };
  /** What to ignore: a directory holding only unversioned files as a whole, else its unversioned files. */
  const ignorePatterns = (row: TreeRow, untracked: string[]): string[] => {
    if (row.kind !== "dir" || untracked.length === 0) return untracked;
    const prefix = `${row.path}/`;
    const all = (list.files.files ?? []).every((f) => !f.startsWith(prefix) || list.status.get(f) === Status.StatusUntracked);
    return all ? [prefix] : untracked;
  };
  const changed = () => {
    refreshChanges(root);
    loadFileList(root).catch(() => undefined);
  };
  const addToVcs = async (paths: string[]) => {
    if (paths.length === 0) return;
    try {
      await ChangesService.AddToVCS(root, paths);
      changed();
    } catch (err) {
      notifyError("Add failed", err);
    }
  };
  const ignore = async (file: IgnoreFile, patterns: string[]) => {
    const ok = await confirm({
      title: `Add to ${file}`,
      message: file === ".gitignore" ? "Add these entries to the .gitignore at the repository root?" : "Add these entries to .git/info/exclude? They are ignored in this clone only.",
      details: patterns.map((p) => `/${p}`),
      confirmLabel: "Add",
    });
    if (!ok) return;
    try {
      await (file === ".gitignore" ? ChangesService.Ignore(root, patterns) : ChangesService.Exclude(root, patterns));
      changed();
    } catch (err) {
      notifyError(`Could not add to ${file}`, err);
    }
  };
  const showDiff = (row: TreeRow) => {
    const change = row.kind === "file" ? list.changes.get(row.path) : undefined;
    if (change) showDiffDialog(root, change, dark);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (matchHotkey(EXPAND_ALL_KEY, e.nativeEvent)) {
      e.preventDefault();
      store.set((s) => ({ ...s, expanded: allDirs(list) }));
      return;
    }
    if (matchHotkey(COLLAPSE_ALL_KEY, e.nativeEvent)) {
      e.preventDefault();
      store.set((s) => ({ ...s, expanded: new Set([""]) }));
      return;
    }
    const row = rows[selIndex];
    // Handled here, and kept from the window's shortcuts (⌘D there is the Commit view's).
    if (row && (matchHotkey(ADD_KEY, e.nativeEvent) || matchHotkey(DIFF_KEY, e.nativeEvent))) {
      e.preventDefault();
      e.stopPropagation();
      if (matchHotkey(ADD_KEY, e.nativeEvent)) addToVcs(untrackedUnder(row));
      else showDiff(row);
      return;
    }
    const go = (i: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (r) {
        select(r.path);
        vl.current?.scrollToIndex(rows.indexOf(r));
      }
    };
    switch (e.key) {
      case "ArrowDown":
        go(selIndex + 1);
        break;
      case "ArrowUp":
        go(selIndex < 0 ? 0 : selIndex - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "PageDown":
        go(selIndex + 15);
        break;
      case "PageUp":
        go(selIndex - 15);
        break;
      case "ArrowRight":
        if (!row) return;
        if (row.hasChildren && !expanded.has(row.path)) setExpanded(row.path, true);
        else if (row.hasChildren) go(selIndex + 1);
        break;
      case "ArrowLeft":
        if (!row) return;
        if (row.hasChildren && expanded.has(row.path) && row.kind !== "root") setExpanded(row.path, false);
        else if (row.parent !== null) go(rows.findIndex((r) => r.path === row.parent && r.kind !== "file"));
        break;
      case "Enter":
        if (row) open(row);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const menu = (e: React.MouseEvent, row: TreeRow) => {
    select(row.path);
    const isDir = row.kind !== "file";
    const isFile = row.kind === "file";
    const untracked = untrackedUnder(row);
    const patterns = ignorePatterns(row, untracked);
    const items: (MenuItem | false)[] = [
      isFile && { label: "Open", onClick: () => openViewerTab(root, row.path) },
      isFile && { label: "Annotate", onClick: () => openViewerTab(root, row.path, { annotate: true }) },
      row.kind !== "submodule" && { label: "Show History", onClick: () => showHistory(root, row.path) },
      { separator: true },
      row.kind !== "submodule" && { label: "Add", shortcut: hotkeyLabel(ADD_KEY), disabled: untracked.length === 0, onClick: () => addToVcs(untracked) },
      untracked.length > 0 && {
        label: "Add to .gitignore",
        submenu: [
          { label: ".gitignore", onClick: () => ignore(".gitignore", patterns) },
          { label: ".git/info/exclude", onClick: () => ignore(".git/info/exclude", patterns) },
        ],
      },
      { separator: true },
      isFile && { label: "Show Diff", shortcut: hotkeyLabel(DIFF_KEY), disabled: !list.changes.has(row.path), onClick: () => showDiff(row) },
      isFile && { label: "Compare with Revision…", onClick: () => compareWithRevision(root, row.path) },
      row.kind !== "submodule" && { label: "Compare with Branch…", onClick: () => compareWithBranch(root, row.path, isDir) },
      isFile && { label: "Compare with Clipboard", onClick: () => compareWithClipboard(root, row.path) },
      row.kind === "root" && { label: "Compare Branches…", onClick: () => openCompareBranches(root) },
      { separator: true },
      { label: "Copy Path", onClick: () => copyText(joinPath(root, row.path), "Path copied") },
      row.kind !== "root" && { label: "Copy Relative Path", onClick: () => copyText(row.path, "Path copied") },
      { label: revealLabel, onClick: () => reveal(root, row.path) },
      { label: terminalLabel, onClick: () => openInTerminal(root, row.path) },
    ];
    // Sections can be empty (a submodule has no git commands): no stray separators.
    const shown: MenuItem[] = [];
    for (const x of items) {
      if (!x || (x.separator && (shown.length === 0 || shown[shown.length - 1].separator))) continue;
      shown.push(x);
    }
    if (shown[shown.length - 1]?.separator) shown.pop();
    showContextMenu(e, shown);
  };

  return (
    <VirtualList
      ref={vl}
      className="tree hf-tree"
      role="tree"
      ariaLabel="Project files"
      count={rows.length}
      rowHeight={ROW}
      onKeyDown={onKeyDown}
      renderRow={(i, style) => {
        const row = rows[i];
        const isOpen = row.hasChildren && expanded.has(row.path);
        const status = row.kind === "file" ? list.status.get(row.path) : undefined;
        const tinted = row.kind === "dir" && list.changedDirs.has(row.path);
        const ignored = row.kind !== "root" && ignoredDirs.length > 0 && isIgnored(row.path);
        return (
          <div
            key={`${row.kind}:${row.path}`}
            role="treeitem"
            aria-selected={i === selIndex}
            aria-expanded={row.hasChildren ? isOpen : undefined}
            className={`row ${i === selIndex ? "selected" : ""}`}
            style={{ ...style, paddingLeft: 4 + row.depth * 16 }}
            onMouseDown={() => select(row.path)}
            onDoubleClick={() => open(row)}
            onContextMenu={(e) => menu(e, row)}
            title={row.kind === "submodule" ? `${row.path} (submodule)` : undefined}
          >
            <span
              className={`chevron ${isOpen ? "open" : ""} ${row.hasChildren ? "" : "hidden"}`}
              onMouseDown={(e) => {
                e.stopPropagation();
                select(row.path);
                if (row.hasChildren) setExpanded(row.path, !isOpen);
              }}
            >
              <Chevron />
            </span>
            <span className="icon">
              {row.kind === "file" ? <FileIcon path={row.name} /> : row.kind === "submodule" ? <SubmoduleIcon /> : <FolderIcon path={row.name} root={row.kind === "root"} />}
            </span>
            <span className={`name ${row.kind === "root" ? "root" : ""} ${status ? `st-${status}` : ignored ? "st-ignored" : ""} ${tinted ? "hf-dir-changed" : ""}`}>{row.name}</span>
          </div>
        );
      }}
    />
  );
}
