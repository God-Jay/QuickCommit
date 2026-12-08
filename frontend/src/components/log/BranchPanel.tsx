import { useMemo, useState } from "react";
import type { BranchRef } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { BranchIcon, Chevron, Folder } from "../../icons";
import { showContextMenu } from "../../ui/ContextMenu";
import { usePersistentState } from "../../util";

interface Props {
  root: string;
  branches: BranchRef[];
  favorites: string[];
  /** The filter's revisions, e.g. ["refs/heads/main"]. */
  selected: string[];
  onSelect: (ref: string | null) => void;
  onToggleFavorite: (name: string, on: boolean) => void;
  onOpenInNewTab: (ref: string) => void;
}

interface Item {
  id: string;
  kind: "group" | "folder" | "branch" | "head";
  label: string;
  depth: number;
  ref?: string;
  branch?: BranchRef;
  favorite?: boolean;
  hasChildren?: boolean;
}

interface Node {
  name: string;
  children: Map<string, Node>;
  branch?: BranchRef;
}

function insert(root: Node, parts: string[], b: BranchRef) {
  let n = root;
  for (const p of parts.slice(0, -1)) {
    let c = n.children.get("d:" + p);
    if (!c) {
      c = { name: p, children: new Map() };
      n.children.set("d:" + p, c);
    }
    n = c;
  }
  n.children.set("b:" + parts[parts.length - 1], { name: parts[parts.length - 1], children: new Map(), branch: b });
}

/** The branches on the left of the Log: HEAD, local and remote trees; clicking one filters the Log. */
export function BranchPanel({ root, branches, favorites, selected, onSelect, onToggleFavorite, onOpenInNewTab }: Props) {
  const [collapsed, setCollapsed] = usePersistentState<string[]>(`qc.log.branchCollapsed:${root}`, []);
  const [q, setQ] = useState("");
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);
  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const items = useMemo(() => {
    const needle = q.toLowerCase();
    const match = (b: BranchRef) => !needle || b.name.toLowerCase().includes(needle);
    const out: Item[] = [{ id: "head", kind: "head", label: "HEAD (Current Branch)", depth: 0, ref: "HEAD" }];
    const walk = (n: Node, prefix: string, depth: number) => {
      // Folders first, then branches; favourites first among branches.
      const kids = [...n.children.values()].sort((a, b) => {
        if (!!a.branch !== !!b.branch) return a.branch ? 1 : -1;
        if (a.branch && b.branch) {
          const fa = favSet.has(a.branch.name), fb = favSet.has(b.branch.name);
          if (fa !== fb) return fa ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });
      for (const k of kids) {
        const id = `${prefix}/${k.name}`;
        if (k.branch) {
          const b = k.branch;
          out.push({ id, kind: "branch", label: k.name, depth, ref: (b.remote ? "refs/remotes/" : "refs/heads/") + b.name, branch: b, favorite: favSet.has(b.name) });
        } else {
          out.push({ id, kind: "folder", label: k.name, depth, hasChildren: true });
          if (!collapsedSet.has(id) || needle) walk(k, id, depth + 1);
        }
      }
    };
    const local: Node = { name: "", children: new Map() };
    const remote: Node = { name: "", children: new Map() };
    for (const b of branches) {
      if (!match(b)) continue;
      insert(b.remote ? remote : local, b.name.split("/"), b);
    }
    for (const [id, label, tree] of [
      ["local", "Local", local],
      ["remote", "Remote", remote],
    ] as const) {
      if (tree.children.size === 0) continue;
      out.push({ id, kind: "group", label, depth: 0, hasChildren: true });
      if (!collapsedSet.has(id) || needle) walk(tree, id, 1);
    }
    return out;
  }, [branches, collapsedSet, favSet, q]);

  const toggleCollapse = (id: string) => setCollapsed(collapsedSet.has(id) ? collapsed.filter((c) => c !== id) : [...collapsed, id]);

  const menu = (e: React.MouseEvent, it: Item) => {
    if (!it.ref) return;
    const b = it.branch;
    showContextMenu(e, [
      { label: "Show in Log", onClick: () => onSelect(it.ref!) },
      { label: "Open in New Log Tab", onClick: () => onOpenInNewTab(it.ref!) },
      b && { separator: true },
      b && { label: it.favorite ? "Remove from Favorites" : "Add to Favorites", onClick: () => onToggleFavorite(b.name, !it.favorite) },
      b && !b.current && hasAction("branch.checkout") && { label: "Checkout", onClick: () => runAction("branch.checkout", root, b.name) },
    ]);
  };

  return (
    <div className="lg-branches">
      <div className="toolbar lg-pane-header">
        <input className="input lg-branch-search" placeholder="Branches" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search branches" />
      </div>
      <div className="lg-branch-tree" role="tree">
        {items.map((it) => {
          const isSel = !!it.ref && selected.length === 1 && selected[0] === it.ref;
          const open = !collapsedSet.has(it.id) || !!q;
          return (
            <div
              key={it.id}
              role="treeitem"
              aria-selected={isSel}
              className={`lg-branch ${isSel ? "selected" : ""} ${it.kind === "group" ? "group" : ""} ${it.branch?.current ? "current" : ""}`}
              style={{ paddingLeft: 6 + it.depth * 14 }}
              title={it.branch ? it.branch.name + (it.branch.upstream ? ` → ${it.branch.upstream}` : "") : undefined}
              onClick={() => {
                if (it.hasChildren) toggleCollapse(it.id);
                else if (it.ref) onSelect(isSel ? null : it.ref);
              }}
              onContextMenu={(e) => menu(e, it)}
            >
              {it.hasChildren ? (
                <span className={`chevron ${open ? "open" : ""}`}>
                  <Chevron size={10} />
                </span>
              ) : (
                <span className="chevron" />
              )}
              {it.kind === "folder" ? <Folder size={13} /> : it.kind === "branch" || it.kind === "head" ? <BranchIcon size={13} /> : null}
              <span className="lg-branch-name">{it.label}</span>
              {it.branch && (
                <button
                  className={`lg-star ${it.favorite ? "on" : ""}`}
                  title={it.favorite ? "Remove from Favorites" : "Add to Favorites"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite(it.branch!.name, !it.favorite);
                  }}
                >
                  {it.favorite ? "★" : "☆"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
