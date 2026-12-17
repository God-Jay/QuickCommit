import { useMemo, useState } from "react";
import { matchHotkey } from "../../hotkeys";
import type { CommitFileChange } from "../../../bindings/quickcommit/internal/git/models";
import { Chevron } from "../../icons";
import { FileIcon, FolderIcon } from "../FileTypeIcon";

interface TNode {
  id: string;
  name: string;
  file?: CommitFileChange;
  children: TNode[];
}

function build(files: CommitFileChange[]): TNode[] {
  const root: TNode = { id: "", name: "", children: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let n = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const id = "d:" + parts.slice(0, i + 1).join("/");
      let c = n.children.find((x) => x.id === id);
      if (!c) {
        c = { id, name: parts[i], children: [] };
        n.children.push(c);
      }
      n = c;
    }
    n.children.push({ id: "f:" + f.path, name: parts[parts.length - 1], file: f, children: [] });
  }
  const compress = (n: TNode): TNode => {
    while (!n.file && n.children.length === 1 && !n.children[0].file) {
      const c = n.children[0];
      n = { ...c, name: `${n.name}/${c.name}` };
    }
    n.children = n.children.map(compress);
    n.children.sort((a, b) => (!!a.file === !!b.file ? a.name.localeCompare(b.name) : a.file ? 1 : -1));
    return n;
  };
  return compress(root).children;
}

/** The ids of every folder of the tree, for Collapse All. */
export function folderIds(files: CommitFileChange[]): string[] {
  const out: string[] = [];
  const walk = (ns: TNode[]) => {
    for (const n of ns) {
      if (n.file) continue;
      out.push(n.id);
      walk(n.children);
    }
  };
  walk(build(files));
  return out;
}

/** The files in the order the tree shows them, folders expanded. */
export function treeOrder(files: CommitFileChange[]): CommitFileChange[] {
  const out: CommitFileChange[] = [];
  const walk = (ns: TNode[]) => ns.forEach((n) => (n.file ? out.push(n.file) : walk(n.children)));
  walk(build(files));
  return out;
}

/** The folders a file is in, as ids of folderIds (so they can be expanded to show it). */
export function folderIdsOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => "d:" + parts.slice(0, i + 1).join("/"));
}

export const EXPAND_ALL_KEY = "mod+=";
export const COLLAPSE_ALL_KEY = "mod+-";

const MAX_ROWS = 5000;

/** Changed files of a commit (or between two revisions) as a folder tree. */
export function FileTree({
  files,
  selected,
  onSelect,
  onOpen,
  onContextMenu,
  openOnClick,
  ...props
}: {
  files: CommitFileChange[];
  selected?: string | null;
  onSelect?: (f: CommitFileChange) => void;
  onOpen: (f: CommitFileChange) => void;
  onContextMenu?: (f: CommitFileChange, e: React.MouseEvent) => void;
  /** Clicking a file also opens it (selecting a file shows its diff). */
  openOnClick?: boolean;
  /** Collapsed folders, when the parent controls them (Expand All / Collapse All buttons). */
  collapsed?: Set<string>;
  onCollapsedChange?: (c: Set<string>) => void;
}) {
  const tree = useMemo(() => build(files), [files]);
  const [own, setOwn] = useState<Set<string>>(new Set());
  const collapsed = props.collapsed ?? own;
  const setCollapsed = props.onCollapsedChange ?? setOwn;
  const rows: { node: TNode; depth: number }[] = [];
  const walk = (ns: TNode[], depth: number) => {
    for (const n of ns) {
      if (rows.length >= MAX_ROWS) return;
      rows.push({ node: n, depth });
      if (!n.file && !collapsed.has(n.id)) walk(n.children, depth + 1);
    }
  };
  walk(tree, 0);
  const fileRows = rows.filter((r) => r.node.file);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (matchHotkey(EXPAND_ALL_KEY, e.nativeEvent) || matchHotkey(COLLAPSE_ALL_KEY, e.nativeEvent)) {
      e.preventDefault();
      setCollapsed(matchHotkey(EXPAND_ALL_KEY, e.nativeEvent) ? new Set() : new Set(folderIds(files)));
      return;
    }
    if (!onSelect || fileRows.length === 0) return;
    const i = fileRows.findIndex((r) => r.node.file!.path === selected);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = fileRows[Math.max(0, Math.min(fileRows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      onSelect(next.node.file!);
    } else if (e.key === "Enter" && i >= 0) {
      onOpen(fileRows[i].node.file!);
    }
  };

  if (files.length === 0) return <div className="lg-empty muted">No changed files</div>;
  return (
    <div className="lg-files" tabIndex={0} onKeyDown={onKeyDown} role="tree">
      {rows.map(({ node, depth }) => {
        const f = node.file;
        const open = !collapsed.has(node.id);
        return (
          <div
            key={node.id}
            role="treeitem"
            className={`lg-file ${f && f.path === selected ? "selected" : ""}`}
            style={{ paddingLeft: 4 + depth * 14 }}
            title={f ? (f.oldPath ? `${f.oldPath} → ${f.path}` : f.path) : undefined}
            onClick={() => {
              if (!f) {
                const next = new Set(collapsed);
                if (open) next.add(node.id);
                else next.delete(node.id);
                setCollapsed(next);
              } else {
                onSelect?.(f);
                if (openOnClick || !onSelect) onOpen(f);
              }
            }}
            onDoubleClick={() => f && onSelect && !openOnClick && onOpen(f)}
            onContextMenu={(e) => f && onContextMenu?.(f, e)}
          >
            <span className={`chevron ${open ? "open" : ""}`}>{!f && <Chevron size={10} />}</span>
            {f ? <FileIcon path={node.name} /> : <FolderIcon path={node.name} />}
            <span className={`lg-file-name ${f ? `st-${f.status}` : ""}`}>{node.name}</span>
            {f?.oldPath && <span className="hint muted">← {f.oldPath}</span>}
            {!f && <span className="hint muted">{countFiles(node)}</span>}
          </div>
        );
      })}
      {rows.length >= MAX_ROWS && <div className="lg-empty muted">…and more files</div>}
    </div>
  );
}

function countFiles(n: TNode): number {
  return n.file ? 1 : n.children.reduce((s, c) => s + countFiles(c), 0);
}
