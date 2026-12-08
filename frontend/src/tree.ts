import { Status, type Change } from "../bindings/quickcommit/internal/git/models";
import type { Changelist } from "../bindings/quickcommit/internal/changes/models";

export type Grouping = "directory" | "flat";

export interface TreeNode {
  id: string;
  kind: "root" | "dir" | "file";
  name: string;
  /** For flat grouping: the file's directory, shown dimmed after the name. */
  hint?: string;
  children: TreeNode[];
  change?: Change;
  /** Paths of every checkable file at or below this node. */
  files: string[];
  /** Root nodes of a changelist: its id ("" for Unversioned Files). */
  listId?: string;
  /** The active changelist, where new changes go. */
  active?: boolean;
  /** Changelist comment, shown as a tooltip. */
  comment?: string;
}

export interface Row {
  node: TreeNode;
  depth: number;
  parentId: string | null;
}

export const ROOT_CHANGES = "root:changes";
export const ROOT_UNVERSIONED = "root:unversioned";
/** Prefix of changelist root ids. */
export const ROOT_LIST = "cl:";

export function isCheckable(c: Change): boolean {
  return c.status !== Status.StatusConflict;
}

/** By default every tracked change is included and unversioned files are not. */
export function checkedByDefault(c: Change): boolean {
  return isCheckable(c) && c.status !== Status.StatusUntracked;
}

export function isRootId(id: string): boolean {
  return id.startsWith("root:") || id.startsWith(ROOT_LIST);
}

/**
 * Builds the changes tree. With changelists, each list is a root (the
 * default one first, then the others), followed by Unversioned Files for
 * untracked files that are in no list. Without, there is one "Changes" root.
 */
export function buildTree(changes: Change[], grouping: Grouping, lists?: Changelist[] | null, activeId?: string): TreeNode[] {
  if (!lists || lists.length === 0) {
    const tracked = changes.filter((c) => c.status !== Status.StatusUntracked);
    const untracked = changes.filter((c) => c.status === Status.StatusUntracked);
    const roots: TreeNode[] = [makeRoot(ROOT_CHANGES, "Changes", tracked, grouping)];
    if (untracked.length > 0) roots.push(makeRoot(ROOT_UNVERSIONED, "Unversioned Files", untracked, grouping));
    return roots;
  }
  const byPath = new Map(changes.map((c) => [c.path, c]));
  const placed = new Set<string>();
  const ordered = [...lists.filter((l) => l.id === "default"), ...lists.filter((l) => l.id !== "default")];
  const roots: TreeNode[] = [];
  for (const l of ordered) {
    const files: Change[] = [];
    for (const p of l.files ?? []) {
      const c = byPath.get(p);
      if (c && !placed.has(p)) {
        placed.add(p);
        files.push(c);
      }
    }
    if (l.id === "default") {
      // Tracked changes the backend has not assigned yet (it always should).
      for (const c of changes) {
        if (!placed.has(c.path) && c.status !== Status.StatusUntracked && !lists.some((x) => x.files?.includes(c.path))) {
          placed.add(c.path);
          files.push(c);
        }
      }
    }
    const root = makeRoot(ROOT_LIST + l.id, l.name, files, grouping);
    root.listId = l.id;
    root.active = l.id === activeId;
    root.comment = l.comment;
    roots.push(root);
  }
  // Everything left is unversioned (tracked changes always land in a list above).
  const untracked = changes.filter((c) => !placed.has(c.path));
  if (untracked.length > 0) {
    const u = makeRoot(ROOT_UNVERSIONED, "Unversioned Files", untracked, grouping);
    u.listId = "";
    roots.push(u);
  }
  return roots;
}

function allChanges(n: TreeNode): Change[] {
  if (n.kind === "file") return n.change ? [n.change] : [];
  return n.children.flatMap(allChanges);
}

function makeRoot(id: string, name: string, changes: Change[], grouping: Grouping): TreeNode {
  const root: TreeNode = { id, kind: "root", name, children: [], files: [] };
  if (grouping === "flat") {
    root.children = changes.map((c) => fileNode(id, c, true)).sort(byName);
  } else {
    for (const c of changes) insert(root, c);
    root.children = root.children.map(compress);
    sortDeep(root);
  }
  collectFiles(root);
  return root;
}

function fileNode(prefix: string, c: Change, withHint: boolean): TreeNode {
  const slash = c.path.lastIndexOf("/");
  return {
    id: `${prefix}/f:${c.path}`,
    kind: "file",
    name: c.path.slice(slash + 1),
    hint: withHint && slash > 0 ? c.path.slice(0, slash) : undefined,
    children: [],
    change: c,
    files: [],
  };
}

function insert(root: TreeNode, c: Change) {
  const parts = c.path.split("/");
  let node = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const dirPath = parts.slice(0, i + 1).join("/");
    const id = `${root.id}/d:${dirPath}`;
    let next = node.children.find((n) => n.id === id);
    if (!next) {
      next = { id, kind: "dir", name: parts[i], children: [], files: [] };
      node.children.push(next);
    }
    node = next;
  }
  node.children.push(fileNode(root.id, c, false));
}

/** Folds chains of single-child directories into one node: "src/main/java". */
function compress(node: TreeNode): TreeNode {
  if (node.kind !== "dir") return node;
  while (node.children.length === 1 && node.children[0].kind === "dir") {
    const child = node.children[0];
    node = { ...child, name: `${node.name}/${child.name}` };
  }
  node.children = node.children.map(compress);
  return node;
}

function byName(a: TreeNode, b: TreeNode): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.hint ?? "").localeCompare(b.hint ?? "");
}

function sortDeep(node: TreeNode) {
  node.children.sort((a, b) => {
    if ((a.kind === "dir") !== (b.kind === "dir")) return a.kind === "dir" ? -1 : 1;
    return byName(a, b);
  });
  node.children.forEach(sortDeep);
}

function collectFiles(node: TreeNode): string[] {
  if (node.kind === "file") {
    return node.change && isCheckable(node.change) ? [node.change.path] : [];
  }
  node.files = node.children.flatMap(collectFiles);
  return node.files;
}

/** Paths a node toggles: itself for a file, every checkable file below it otherwise. */
export function nodeFiles(node: TreeNode): string[] {
  if (node.kind === "file") return node.change && isCheckable(node.change) ? [node.change.path] : [];
  return node.files;
}

/** Every change at or below a node, conflicts included (for context actions). */
export function nodeChanges(node: TreeNode): Change[] {
  return allChanges(node);
}

/** The directory path of a dir node ("" for others). */
export function dirPath(node: TreeNode): string {
  const i = node.id.indexOf("/d:");
  return node.kind === "dir" && i >= 0 ? node.id.slice(i + 3) : "";
}

export function visibleRows(roots: TreeNode[], collapsed: Set<string>): Row[] {
  const rows: Row[] = [];
  const walk = (node: TreeNode, depth: number, parentId: string | null) => {
    rows.push({ node, depth, parentId });
    if (node.children.length > 0 && !collapsed.has(node.id)) {
      for (const child of node.children) walk(child, depth + 1, node.id);
    }
  };
  for (const r of roots) walk(r, 0, null);
  return rows;
}

export function allContainerIds(roots: TreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (n: TreeNode) => {
    if (n.children.length > 0) {
      ids.push(n.id);
      n.children.forEach(walk);
    }
  };
  roots.forEach(walk);
  return ids;
}

export type CheckState = "checked" | "unchecked" | "mixed";

/** Checkbox state of a node; files in `partial` have only some lines included. */
export function checkState(node: TreeNode, checked: Set<string>, partial?: Set<string>): CheckState {
  const files = nodeFiles(node);
  if (files.length === 0) return "unchecked";
  let n = 0;
  let mixed = false;
  for (const f of files) {
    if (partial?.has(f)) mixed = true;
    else if (checked.has(f)) n++;
  }
  if (mixed) return "mixed";
  return n === 0 ? "unchecked" : n === files.length ? "checked" : "mixed";
}
