import { Status, type Change } from "../bindings/quickcommit/internal/git/models";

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
}

export interface Row {
  node: TreeNode;
  depth: number;
  parentId: string | null;
}

export const ROOT_CHANGES = "root:changes";
export const ROOT_UNVERSIONED = "root:unversioned";

export function isCheckable(c: Change): boolean {
  return c.status !== Status.StatusConflict;
}

/** By default every tracked change is included and unversioned files are not. */
export function checkedByDefault(c: Change): boolean {
  return isCheckable(c) && c.status !== Status.StatusUntracked;
}

export function buildTree(changes: Change[], grouping: Grouping): TreeNode[] {
  const tracked = changes.filter((c) => c.status !== Status.StatusUntracked);
  const untracked = changes.filter((c) => c.status === Status.StatusUntracked);
  const roots: TreeNode[] = [makeRoot(ROOT_CHANGES, "Changes", tracked, grouping)];
  if (untracked.length > 0) {
    roots.push(makeRoot(ROOT_UNVERSIONED, "Unversioned Files", untracked, grouping));
  }
  return roots;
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

export function checkState(node: TreeNode, checked: Set<string>): CheckState {
  const files = nodeFiles(node);
  if (files.length === 0) return "unchecked";
  let n = 0;
  for (const f of files) if (checked.has(f)) n++;
  return n === 0 ? "unchecked" : n === files.length ? "checked" : "mixed";
}
