import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BranchService } from "../../../bindings/quickcommit";
import type { BranchEntry, TagEntry } from "../../../bindings/quickcommit/internal/git/models";
import { loadBranches, type Branches } from "./common";
import { runAction } from "../../actions";
import { useRepoChanged } from "../../api";
import { STATE_LABEL } from "../../format";
import { hotkeyLabel } from "../../hotkeys";
import { BranchIcon, Chevron } from "../../icons";
import { showContextMenu } from "../../ui/ContextMenu";
import { openDialog } from "../../ui/Dialog";
import { notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { itemMenu, type PopupItem } from "./branchMenu";
import { openCheckoutRevisionDialog, openMergeDialog, openNewTagDialog, openRebaseDialog } from "./dialogs";
import { openNewBranchDialog } from "./NewBranchDialog";
import "./branches.css";

/** Opens the branch popup under the visible branch button of the project bar. */
export function openBranchPopup(root: string) {
  const btn = [...document.querySelectorAll<HTMLElement>(".branch-button")].find((el) => el.offsetParent !== null);
  const r = btn?.getBoundingClientRect();
  const anchor = { x: r ? r.left : 12, y: r ? r.bottom + 4 : 48 };
  return openDialog<void>((close) => <BranchPopup root={root} anchor={anchor} close={close} />);
}

interface ActionRow {
  type: "action";
  key: string;
  label: string;
  shortcut?: string;
  run: () => void;
}
interface ItemRow {
  type: "item";
  key: string;
  item: PopupItem;
}
interface HeaderRow {
  type: "header";
  key: string;
  label: string;
  group?: string;
  count?: number;
}
type Row = ActionRow | ItemRow | HeaderRow;

const TAG_LIMIT = 50;

function BranchPopup({ root, anchor, close }: { root: string; anchor: { x: number; y: number }; close: () => void }) {
  const [list, setList] = useState<Branches | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [collapsed, setCollapsed] = usePersistentState<Record<string, boolean>>("qc.branchPopup.collapsed", { tags: true });
  const listRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => {
    loadBranches(root)
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [root]);
  useEffect(reload, [reload]);
  useRepoChanged(root, reload);

  const q = query.trim().toLowerCase();
  const match = (s: string) => !q || s.toLowerCase().includes(q);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const actions: ActionRow[] = [
      { type: "action", key: "a:new", label: "New Branch…", run: () => openNewBranchDialog(root) },
      { type: "action", key: "a:rev", label: "Checkout Tag or Revision…", run: () => openCheckoutRevisionDialog(root) },
      { type: "action", key: "a:update", label: "Update Project…", shortcut: hotkeyLabel("mod+t"), run: () => runAction("update.project", root) },
      { type: "action", key: "a:pull", label: "Pull…", run: () => runAction("pull.open", root) },
      { type: "action", key: "a:push", label: "Push…", shortcut: hotkeyLabel("mod+shift+k"), run: () => runAction("push.open", root) },
      { type: "action", key: "a:fetch", label: "Fetch", run: () => runAction("fetch", root) },
      { type: "action", key: "a:merge", label: "Merge…", run: () => openMergeDialog(root) },
      { type: "action", key: "a:rebase", label: "Rebase…", run: () => openRebaseDialog(root) },
      { type: "action", key: "a:tag", label: "New Tag…", run: () => openNewTagDialog(root) },
      { type: "action", key: "a:remotes", label: "Manage Remotes…", run: () => runAction("remotes.open", root) },
    ];
    out.push(...actions.filter((a) => match(a.label)));
    if (!list) return out;

    const favs = new Set(list.favorites ?? []);
    const byFav = (a: BranchEntry, b: BranchEntry) => Number(favs.has(b.ref)) - Number(favs.has(a.ref));
    const group = (id: string, label: string, items: PopupItem[]) => {
      if (items.length === 0) return;
      const open = !!q || !collapsed[id];
      out.push({ type: "header", key: "h:" + id, label, group: id, count: items.length });
      if (open) items.forEach((item) => out.push({ type: "item", key: `${id}:${item.kind === "tag" ? item.t.name : item.b.ref}`, item }));
    };

    const local = list.local.filter((b) => match(b.name));
    const recent = (list.recent ?? [])
      .filter((n) => n !== list.head && match(n))
      .slice(0, 5)
      .map((n) => list.local.find((b) => b.name === n))
      .filter(Boolean) as BranchEntry[];
    group("recent", "Recent", recent.map((b) => ({ kind: "local", b })));
    group("local", "Local", [...local].sort(byFav).map((b) => ({ kind: "local", b })));
    group("remote", "Remote", list.remote.filter((b) => match(b.name)).sort(byFav).map((b) => ({ kind: "remote", b })));
    const tags = list.tags.filter((t) => match(t.name));
    group("tags", "Tags", (q ? tags : tags.slice(0, TAG_LIMIT)).map((t: TagEntry) => ({ kind: "tag", t })));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, q, collapsed, root]);

  const selectable = rows.map((r, i) => (r.type === "header" ? -1 : i)).filter((i) => i >= 0);
  useEffect(() => {
    // Searching selects the first branch (else the first action).
    const firstItem = rows.findIndex((r) => r.type === "item");
    setSel(q && firstItem >= 0 ? firstItem : (selectable[0] ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useLayoutEffect(() => {
    listRef.current?.querySelector(`[data-row="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const openItem = (index: number, item: PopupItem) => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${index}"]`);
    const r = el?.getBoundingClientRect();
    if (!list) return;
    showContextMenu({ clientX: r ? r.right - 6 : anchor.x + 300, clientY: r ? r.top - 4 : anchor.y }, itemMenu(root, list, item, close, reload));
  };

  const activate = (index: number) => {
    const row = rows[index];
    if (!row) return;
    if (row.type === "action") {
      close();
      row.run();
    } else if (row.type === "item") {
      openItem(index, row.item);
    } else if (row.group) {
      setCollapsed({ ...collapsed, [row.group]: !collapsed[row.group] });
    }
  };

  const toggleFavorite = (ref: string, fav: boolean) => {
    BranchService.SetFavorite(root, ref, fav).then(reload, (err) => notifyError("Could not update favourites", err));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const menuOpen = !!document.querySelector(".context-menu");
    if (e.key === "Escape") {
      e.stopPropagation();
      if (!menuOpen) close();
      return;
    }
    if (menuOpen) return;
    const pos = selectable.indexOf(sel);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = selectable[Math.max(0, Math.min(selectable.length - 1, pos + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next !== undefined) setSel(next);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      activate(sel);
    } else if (e.key === "ArrowRight" && rows[sel]?.type === "item") {
      e.preventDefault();
      activate(sel);
    }
    e.stopPropagation();
  };

  const favs = new Set(list?.favorites ?? []);
  const head = list?.head;

  return (
    <div className="dialog-backdrop bp-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="bp-popup" style={{ left: anchor.x, top: anchor.y }} onKeyDown={onKeyDown} role="dialog" aria-label="Branches">
        <input className="bp-search" placeholder="Search for branches and actions" value={query} autoFocus spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        {list && !list.head && <div className="bp-note">HEAD is detached at {list.headHash.slice(0, 8)}</div>}
        {list?.state && <div className="bp-note bp-warn">{STATE_LABEL[list.state] ?? list.state} in progress</div>}
        {error && <div className="bp-note error-text">{error}</div>}
        <div className="bp-rows" ref={listRef}>
          {rows.map((row, i) => {
            if (row.type === "header") {
              const open = !!q || !collapsed[row.group ?? ""];
              return (
                <div key={row.key} className="bp-header" onClick={() => activate(i)}>
                  <span className={`bp-caret ${open ? "open" : ""}`}>
                    <Chevron size={10} />
                  </span>
                  {row.label}
                  <span className="bp-dim">{row.count}</span>
                </div>
              );
            }
            if (row.type === "action") {
              return (
                <div key={row.key} data-row={i} className={`bp-item bp-action ${sel === i ? "selected" : ""}`} onMouseMove={() => sel !== i && setSel(i)} onClick={() => activate(i)}>
                  <span className="bp-label">{row.label}</span>
                  {row.shortcut && <span className="bp-shortcut">{row.shortcut}</span>}
                </div>
              );
            }
            const it = row.item;
            const ref = it.kind === "tag" ? "refs/tags/" + it.t.name : it.b.ref;
            const name = it.kind === "tag" ? it.t.name : it.b.name;
            const isCurrent = it.kind === "local" && it.b.name === head;
            const fav = favs.has(ref);
            return (
              <div
                key={row.key}
                data-row={i}
                className={`bp-item ${sel === i ? "selected" : ""} ${isCurrent ? "current" : ""}`}
                onMouseMove={() => sel !== i && setSel(i)}
                onClick={() => activate(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSel(i);
                  if (list) showContextMenu(e, itemMenu(root, list, it, close, reload));
                }}
                title={it.kind === "tag" ? `${it.t.name} → ${it.t.hash.slice(0, 8)} ${it.t.subject}` : `${it.b.name} → ${it.b.hash.slice(0, 8)} ${it.b.subject}`}
              >
                {it.kind !== "tag" ? (
                  <button
                    className={`bp-star ${fav ? "on" : ""}`}
                    title={fav ? "Remove from favorites" : "Add to favorites"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(ref, !fav);
                    }}
                  >
                    {fav ? "★" : "☆"}
                  </button>
                ) : (
                  <span className="bp-star-space" />
                )}
                {it.kind === "tag" ? <span className="bp-tag-icon">◇</span> : <BranchIcon />}
                <span className="bp-label">{name}</span>
                {it.kind === "local" && <Tracking b={it.b} />}
                <span className="bp-more">
                  <Chevron size={10} />
                </span>
              </div>
            );
          })}
          {!list && !error && <div className="bp-note">Loading…</div>}
          {list && q && !rows.some((r) => r.type === "item") && <div className="bp-note">No branches match “{query}”</div>}
        </div>
      </div>
    </div>
  );
}

function Tracking({ b }: { b: BranchEntry }) {
  if (!b.upstream) return null;
  if (b.gone) return <span className="bp-dim" title={`${b.upstream} no longer exists`}>gone</span>;
  return (
    <span className="bp-track" title={`Tracks ${b.upstream}`}>
      {b.ahead > 0 && <span className="ahead">↑{b.ahead}</span>}
      {b.behind > 0 && <span className="behind">↓{b.behind}</span>}
      <span className="bp-dim">{b.upstream}</span>
    </span>
  );
}
