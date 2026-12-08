import { useMemo, useState } from "react";
import type { BranchRef } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { matchHotkey, hotkeyLabel } from "../../hotkeys";
import { BranchIcon, Chevron, ChevronLeft, CollapseAll, CompareIcon, DiffIcon, ExpandAll, Folder, Plus, StarIcon, TargetIcon, Trash } from "../../icons";
import { showContextMenu } from "../../ui/ContextMenu";
import { usePersistentState } from "../../util";
import { GearIcon } from "../tools/icons";

interface Props {
  root: string;
  branches: BranchRef[];
  favorites: string[];
  /** The filter's revisions, e.g. ["refs/heads/main"]. */
  selected: string[];
  onSelect: (ref: string | null) => void;
  onToggleFavorite: (name: string, on: boolean) => void;
  onOpenInNewTab: (ref: string) => void;
  /** Hide the branch panel. */
  onHide: () => void;
  /** Select a commit in the Log (Navigate Log to Branch Head). */
  onNavigate: (hash: string) => void;
}

export const EXPAND_ALL_KEY = "mod+=";
export const COLLAPSE_ALL_KEY = "mod+-";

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

/** The branches on the left of the Log: HEAD, local and remote trees; double-clicking one filters the Log. */
export function BranchPanel({ root, branches, favorites, selected, onSelect, onToggleFavorite, onOpenInNewTab, onHide, onNavigate }: Props) {
  const [collapsed, setCollapsed] = usePersistentState<string[]>(`qc.log.branchCollapsed:${root}`, []);
  const [groupByDir, setGroupByDir] = usePersistentState("qc.log.branchGroupByDir", true);
  const [q, setQ] = useState("");
  // The row the toolbar acts on: the last one clicked, else the filtered branch.
  const [focusId, setFocusId] = useState<string | null>(null);
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);
  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const { items, folderIds } = useMemo(() => {
    const needle = q.toLowerCase();
    const match = (b: BranchRef) => !needle || b.name.toLowerCase().includes(needle);
    const out: Item[] = [{ id: "head", kind: "head", label: "HEAD (Current Branch)", depth: 0, ref: "HEAD" }];
    const folderIds: string[] = [];
    // Every folder, shown or not, for Collapse All.
    const allFolders = (n: Node, prefix: string) => {
      for (const k of n.children.values()) {
        if (k.branch) continue;
        folderIds.push(`${prefix}/${k.name}`);
        allFolders(k, `${prefix}/${k.name}`);
      }
    };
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
      // Remote branches are always grouped by remote.
      const parts = groupByDir ? b.name.split("/") : b.remote ? [b.name.slice(0, b.name.indexOf("/")), b.name.slice(b.name.indexOf("/") + 1)] : [b.name];
      insert(b.remote ? remote : local, parts, b);
    }
    for (const [id, label, tree] of [
      ["local", "Local", local],
      ["remote", "Remote", remote],
    ] as const) {
      if (tree.children.size === 0) continue;
      out.push({ id, kind: "group", label, depth: 0, hasChildren: true });
      folderIds.push(id);
      allFolders(tree, id);
      if (!collapsedSet.has(id) || needle) walk(tree, id, 1);
    }
    return { items: out, folderIds };
  }, [branches, collapsedSet, favSet, q, groupByDir]);

  const toggleCollapse = (id: string) => setCollapsed(collapsedSet.has(id) ? collapsed.filter((c) => c !== id) : [...collapsed, id]);
  const expandAll = () => setCollapsed([]);
  const collapseAll = () => setCollapsed(folderIds);

  const focused = (focusId ? items.find((it) => it.id === focusId) : undefined) ?? (selected.length === 1 ? items.find((it) => it.ref === selected[0]) : undefined);
  const fb = focused?.branch;
  const current = branches.find((b) => b.current && !b.remote);
  const isCurrent = !!fb && !fb.remote && !!fb.current;
  const onTreeKey = (e: React.KeyboardEvent) => {
    if (matchHotkey(EXPAND_ALL_KEY, e.nativeEvent)) {
      e.preventDefault();
      expandAll();
    } else if (matchHotkey(COLLAPSE_ALL_KEY, e.nativeEvent)) {
      e.preventDefault();
      collapseAll();
    }
  };
  const options = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenu({ clientX: r.right + 2, clientY: r.top }, [{ label: `${groupByDir ? "✓ " : ""}Group by Directory`, onClick: () => setGroupByDir(!groupByDir) }]);
  };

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
    <div className="lg-branches-pane">
      {/* The vertical toolbar of the IntelliJ Log's branch panel. */}
      <div className="lg-vstrip" role="toolbar" aria-orientation="vertical">
        <button className="icon-btn" title="Hide Branches" onClick={onHide}>
          <ChevronLeft size={14} />
        </button>
        <span className="lg-vsep" />
        <button
          className="icon-btn"
          title={fb ? `New Branch from '${fb.name}'…` : "New Branch…"}
          disabled={!hasAction("branch.new") || (!fb && focused?.kind !== "head")}
          onClick={() => runAction("branch.new", root, fb?.name)}
        >
          <Plus size={14} />
        </button>
        <button
          className="icon-btn"
          title={fb ? `Delete '${fb.name}'` : "Delete Branch"}
          disabled={!fb || isCurrent || !hasAction("branch.delete")}
          onClick={() => fb && runAction("branch.delete", root, fb.name, fb.remote)}
        >
          <Trash size={14} />
        </button>
        <button
          className="icon-btn"
          title={fb && current ? `Compare with '${current.name}'` : "Compare with Current"}
          disabled={!fb || isCurrent || !current || !hasAction("branch.compare")}
          onClick={() => fb && current && runAction("branch.compare", root, current.name, fb.name)}
        >
          <CompareIcon size={14} />
        </button>
        <button
          className="icon-btn"
          title="Show Diff with Working Tree"
          disabled={!fb || !hasAction("diff.worktree")}
          onClick={() => fb && runAction("diff.worktree", root, fb.name)}
        >
          <DiffIcon size={14} />
        </button>
        <button
          className={`icon-btn ${focused?.favorite ? "lg-fav-on" : ""}`}
          title={focused?.favorite ? "Remove from Favorites" : "Add to Favorites"}
          disabled={!fb}
          onClick={() => fb && onToggleFavorite(fb.name, !focused?.favorite)}
        >
          <StarIcon size={14} />
        </button>
        <button
          className="icon-btn"
          title="Navigate Log to Branch Head"
          disabled={!fb?.hash}
          onClick={() => fb?.hash && onNavigate(fb.hash)}
        >
          <TargetIcon size={14} />
        </button>
        <span className="lg-vsep" />
        <button className="icon-btn" title="Options" onClick={options}>
          <GearIcon size={14} />
        </button>
        <span className="lg-vsep" />
        <button className="icon-btn" title={`Expand All (${hotkeyLabel(EXPAND_ALL_KEY)})`} onClick={expandAll}>
          <ExpandAll size={14} />
        </button>
        <button className="icon-btn" title={`Collapse All (${hotkeyLabel(COLLAPSE_ALL_KEY)})`} onClick={collapseAll}>
          <CollapseAll size={14} />
        </button>
      </div>
      <div className="lg-branches">
        <div className="toolbar lg-pane-header">
          <input className="input lg-branch-search" placeholder="Branch or tag" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search branches" />
        </div>
        <div className="lg-branch-tree" role="tree" tabIndex={0} onKeyDown={onTreeKey}>
          {items.map((it) => {
            const isSel = !!it.ref && selected.length === 1 && selected[0] === it.ref;
            const open = !collapsedSet.has(it.id) || !!q;
            return (
              <div
                key={it.id}
                role="treeitem"
                aria-selected={isSel}
                className={`lg-branch ${isSel ? "selected" : ""} ${focused?.id === it.id ? "focused" : ""} ${it.kind === "group" ? "group" : ""} ${it.branch?.current ? "current" : ""}`}
                style={{ paddingLeft: 6 + it.depth * 14 }}
                title={it.branch ? it.branch.name + (it.branch.upstream ? ` → ${it.branch.upstream}` : "") : undefined}
                // Like the IntelliJ Log: a click selects the row, a double click filters the Log by it.
                onClick={() => {
                  setFocusId(it.id);
                  if (it.hasChildren) toggleCollapse(it.id);
                }}
                onDoubleClick={() => {
                  if (!it.hasChildren && it.ref) onSelect(isSel ? null : it.ref);
                }}
                onContextMenu={(e) => {
                  setFocusId(it.id);
                  menu(e, it);
                }}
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
    </div>
  );
}
