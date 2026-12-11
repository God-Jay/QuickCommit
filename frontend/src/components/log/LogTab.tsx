import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitService, LogService } from "../../../bindings/quickcommit";
import type { BranchRef, LogFilter, LogRow } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { useRepoChanged } from "../../api";
import { useHotkey } from "../../hotkeys";
import { Refresh } from "../../icons";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { notify, notifyError } from "../../ui/toast";
import { usePersistentState } from "../../util";
import { BranchPanel } from "./BranchPanel";
import { DetailsPane, type SelectedRow } from "./DetailsPane";
import { FilterBar } from "./FilterBar";
import { LogTable, type LogTableHandle } from "./LogTable";
import { copyText, emptyFilter, isDefaultFilter } from "./model";
import { commitMenu, menuRefs } from "./operations";
import { useLogData } from "./useLogData";

interface Props {
  root: string;
  filter: LogFilter;
  onFilterChange: (f: LogFilter) => void;
  onOpenTab: (f: LogFilter) => void;
  /** The tab is on screen. */
  visible: boolean;
  /** …and its project tab is the active one (keyboard shortcuts). */
  active: boolean;
  dark: boolean;
  /** A commit to select, from log.show / commit.details. */
  selectRequest: { hash: string; seq: number } | null;
}

/** One Log tab: branch panel, filters, the commit table and the details pane. */
export function LogTab({ root, filter, onFilterChange, onOpenTab, visible, active, dark, selectRequest }: Props) {
  const data = useLogData(root, filter, visible);
  const table = useRef<LogTableHandle>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState(-1);
  const anchor = useRef(-1);
  const [branches, setBranches] = useState<BranchRef[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [showBranches, setShowBranches] = usePersistentState("qc.log.showBranches", true);
  const [showDetails, setShowDetails] = usePersistentState("qc.log.showDetails", true);
  const [branchW, setBranchW] = usePersistentState("qc.log.branchWidth", 200);
  const [detailsW, setDetailsW] = usePersistentState("qc.log.detailsWidth", 380);

  const loadBranches = useCallback(async () => {
    try {
      const [b, f] = await Promise.all([GitService.Branches(root), LogService.Favorites(root)]);
      setBranches(b ?? []);
      setFavorites(f ?? []);
    } catch {
      // the table shows the repository's error
    }
  }, [root]);
  useEffect(() => {
    if (visible) loadBranches();
  }, [visible, loadBranches]);

  // Refresh on repository changes, keeping scroll position and selection.
  useRepoChanged(root, () => {
    if (!visible) return;
    data.refresh();
    loadBranches();
  });

  // After the query changes, the focused commit may have moved: find it again.
  const qid = data.query?.id;
  const focusHash = useRef<string | null>(null);
  useEffect(() => {
    const h = focusHash.current;
    if (!qid || !h) return;
    let stale = false;
    LogService.IndexOf(root, qid, h)
      .then((i) => {
        if (stale) return;
        if (i >= 0) {
          setFocus(i);
          anchor.current = i;
        } else {
          setSelected((s) => s.filter((x) => x !== h));
          setFocus(-1);
        }
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [qid, root]);

  // log.show(root, {hash}): select it, clearing filters if it isn't shown.
  const pendingSelect = useRef<{ hash: string; seq: number; cleared: boolean } | null>(null);
  useEffect(() => {
    if (selectRequest) pendingSelect.current = { ...selectRequest, cleared: false };
  }, [selectRequest]);
  useEffect(() => {
    const req = pendingSelect.current;
    if (!req || !qid) return;
    let stale = false;
    LogService.IndexOf(root, qid, req.hash)
      .then((i) => {
        if (stale || pendingSelect.current !== req) return;
        if (i >= 0) {
          pendingSelect.current = null;
          data.ensure(i, i);
          selectIndex(i, { hash: req.hash });
          table.current?.scrollToRow(i);
          table.current?.focus();
        } else if (!isDefaultFilter(filter) && !req.cleared) {
          req.cleared = true;
          onFilterChange(emptyFilter());
        } else {
          pendingSelect.current = null;
          notify({ kind: "info", title: "Commit not found", message: `${req.hash} is not in the log.` });
        }
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qid, selectRequest, root]);

  const selectIndex = (i: number, opts: { hash?: string; toggle?: boolean; range?: boolean } = {}) => {
    const total = data.query?.total ?? 0;
    if (total === 0) return;
    i = Math.max(0, Math.min(total - 1, i));
    const hash = opts.hash ?? data.rowAt(i)?.commit.hash;
    setFocus(i);
    if (!hash) {
      // Not loaded yet (e.g. End on a long history): select it when it arrives.
      pendingIndex.current = { i, range: !!opts.range };
      return;
    }
    pendingIndex.current = null;
    focusHash.current = hash;
    if (opts.range && anchor.current >= 0) {
      const [a, b] = anchor.current < i ? [anchor.current, i] : [i, anchor.current];
      const hs: string[] = [];
      for (let k = a; k <= b && hs.length < 1000; k++) {
        const r = data.rowAt(k);
        if (r) hs.push(r.commit.hash);
      }
      setSelected(hs);
      return;
    }
    anchor.current = i;
    if (opts.toggle) setSelected((s) => (s.includes(hash) ? s.filter((x) => x !== hash) : [...s, hash]));
    else setSelected([hash]);
  };

  const pendingIndex = useRef<{ i: number; range: boolean } | null>(null);
  useEffect(() => {
    const p = pendingIndex.current;
    if (p && data.rowAt(p.i)) selectIndex(p.i, { range: p.range });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.version]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selection: SelectedRow[] = useMemo(
    () =>
      selected
        .map((h) => data.find(h))
        .filter((x): x is SelectedRow => !!x)
        .sort((a, b) => a.index - b.index),
    // data.version: rows arrive later than the selection after a refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected, data.version],
  );

  const onRowMouseDown = (i: number, row: LogRow | undefined, e: React.MouseEvent) => {
    if (!row) return;
    selectIndex(i, { hash: row.commit.hash, toggle: e.metaKey || e.ctrlKey, range: e.shiftKey });
  };

  const openMenu = (i: number, row: LogRow, e: React.MouseEvent) => {
    let rows = selection;
    if (!selectedSet.has(row.commit.hash)) {
      selectIndex(i, { hash: row.commit.hash });
      rows = [{ row, index: i }];
    }
    if (rows.length === 0) return;
    const ctx = { root, rows, headHash: data.query?.headHash ?? "", dark };
    const refs = rows.length === 1 ? menuRefs(rows[0]) : [];
    if (refs.length === 0 || !hasAction("refs.menu")) {
      showContextMenu(e, commitMenu(ctx));
      return;
    }
    // The branch list is loaded first (a quick git call), then the menu opens where it was asked for.
    e.preventDefault();
    const at = { clientX: e.clientX, clientY: e.clientY };
    Promise.resolve(runAction("refs.menu", root, refs) as Promise<MenuItem[]>)
      .catch(() => [])
      .then((refItems) => showContextMenu(at, commitMenu({ ...ctx, refItems })));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const page = table.current?.pageRows() ?? 10;
    const move = (to: number) => {
      e.preventDefault();
      data.ensure(to - 1, to + 1);
      selectIndex(to, { range: e.shiftKey });
      table.current?.scrollToRow(Math.max(0, Math.min((data.query?.total ?? 1) - 1, to)));
    };
    switch (e.key) {
      case "ArrowDown":
        return move(focus + 1);
      case "ArrowUp":
        return move(Math.max(0, focus - 1));
      case "PageDown":
        return move(focus + page);
      case "PageUp":
        return move(Math.max(0, focus - page));
      case "Home":
        return move(0);
      case "End":
        return move((data.query?.total ?? 1) - 1);
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && selection.length > 0) {
      e.preventDefault();
      copyText(selection.map((s) => s.row.commit.hash).join(" "), "Copied");
    }
  };

  useHotkey("mod+r", () => data.refresh(), active && visible);
  useHotkey("f5", () => data.refresh(), active && visible);

  const showCommit = (hash: string) => {
    if (!qid) return;
    LogService.IndexOf(root, qid, hash)
      .then((i) => {
        if (i < 0) return notify({ kind: "info", title: "Commit not in this view", message: hash.slice(0, 8) });
        data.ensure(i, i);
        selectIndex(i, { hash });
        table.current?.scrollToRow(i);
      })
      .catch((err) => notifyError("Show commit", err));
  };

  const resize = (e: React.MouseEvent, side: "left" | "right") => {
    e.preventDefault();
    const startX = e.clientX;
    const start = side === "left" ? branchW : detailsW;
    const moveFn = (ev: MouseEvent) => {
      const d = ev.clientX - startX;
      if (side === "left") setBranchW(Math.max(120, Math.min(500, start + d)));
      else setDetailsW(Math.max(220, Math.min(900, start - d)));
    };
    const up = () => {
      window.removeEventListener("mousemove", moveFn);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", moveFn);
    window.addEventListener("mouseup", up);
  };

  const total = data.query?.total ?? 0;

  return (
    <div className="lg-tab">
      <div className="lg-body">
        {showBranches && (
          <>
            <div className="lg-left" style={{ width: branchW }}>
              <BranchPanel
                root={root}
                branches={branches}
                favorites={favorites}
                selected={filter.branches ?? []}
                onSelect={(ref) => onFilterChange({ ...filter, branches: ref ? [ref] : [] })}
                onOpenInNewTab={(ref) => onOpenTab({ ...emptyFilter(), branches: [ref] })}
                onHide={() => setShowBranches(false)}
                onNavigate={showCommit}
                onToggleFavorite={async (name, on) => {
                  try {
                    await LogService.SetFavorite(root, name, on);
                    setFavorites((f) => (on ? [...f, name] : f.filter((x) => x !== name)));
                  } catch (err) {
                    notifyError("Favorites", err);
                  }
                }}
              />
            </div>
            <div className="splitter" onMouseDown={(e) => resize(e, "left")} />
          </>
        )}
        <div className="lg-center">
          <div className="toolbar lg-toolbar">
            <button className={`icon-btn ${showBranches ? "active" : ""}`} title="Show branches" onClick={() => setShowBranches(!showBranches)}>
              <BranchesIcon />
            </button>
            <FilterBar filter={filter} onChange={onFilterChange} branches={branches} userEmail={data.query?.userEmail ?? ""} />
            <span className="spacer" />
            <span className="muted lg-count">
              {data.loading && !data.query ? "Loading…" : `${total.toLocaleString()} commit${total === 1 ? "" : "s"}`}
              {data.query?.filtered ? " · filtered" : ""}
            </span>
            <button className="icon-btn" title="Refresh (⌘R)" onClick={() => data.refresh()}>
              <Refresh />
            </button>
            <button className={`icon-btn ${showDetails ? "active" : ""}`} title="Show details" onClick={() => setShowDetails(!showDetails)}>
              <DetailsIcon />
            </button>
          </div>
          {data.error ? (
            <div className="lg-empty error-text">{data.error}</div>
          ) : data.query && total === 0 ? (
            <div className="lg-empty muted">{isDefaultFilter(filter) ? "No commits yet" : "No commits match the filters"}</div>
          ) : (
            <LogTable
              ref={table}
              data={data}
              selected={selectedSet}
              focusIndex={focus}
              onRowMouseDown={onRowMouseDown}
              onRowContextMenu={openMenu}
              onRowDoubleClick={() => setShowDetails(true)}
              onKeyDown={onKeyDown}
              onJump={(i) => {
                data.ensure(i, i);
                selectIndex(i);
                table.current?.scrollToRow(i);
              }}
              onSelectHash={(hash) => {
                focusHash.current = hash;
                setSelected([hash]);
              }}
            />
          )}
        </div>
        {showDetails && (
          <>
            <div className="splitter" onMouseDown={(e) => resize(e, "right")} />
            <div className="lg-right" style={{ width: detailsW }}>
              <DetailsPane root={root} selection={selection} dark={dark} onShowCommit={showCommit} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const BranchesIcon = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.5" />
    <path d="M6 2.5v11" />
  </svg>
);

const DetailsIcon = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.5" />
    <path d="M10 2.5v11" />
  </svg>
);
