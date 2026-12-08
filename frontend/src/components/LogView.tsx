import { useEffect, useState } from "react";
import type { LogFilter } from "../../bindings/quickcommit/internal/git/models";
import { hasAction, registerAction, runAction } from "../actions";
import { ChevronDown, Close, Minimize, Plus } from "../icons";
import { showContextMenu } from "../ui/ContextMenu";
import { usePersistentState } from "../util";
import { LogTab } from "./log/LogTab";
import { emptyFilter, requestShow, showRequests, tabTitle, type LogTabState } from "./log/model";
import "./log/log.css";

// log.show(root, {hash?, branch?, path?}): open the Git tool window and filter / select.
registerAction("log.show", (root: string, opts?: { hash?: string; branch?: string; path?: string }) => {
  runAction("toolwindow.show", root, "git");
  requestShow(root, opts ?? {});
});
// commit.details(root, hash): show the commit in the Log with its details.
registerAction("commit.details", (root: string, hash: string) => {
  runAction("toolwindow.show", root, "git");
  requestShow(root, { hash });
});

interface TabsState {
  tabs: LogTabState[];
  active: string;
}

const newId = () => Math.random().toString(36).slice(2, 10);
const initialTabs = (): TabsState => {
  const id = newId();
  return { tabs: [{ id, filter: emptyFilter() }], active: id };
};

/**
 * The Git tool window: Log tabs, each with its own filters (persisted per
 * project), and "+" to add one.
 */
export function LogView({ root, visible, active = visible, dark = false }: { root: string; visible: boolean; active?: boolean; dark?: boolean }) {
  const [state, setState] = usePersistentState<TabsState>(`qc.logTabs:${root}`, initialTabs());
  const tabs = state.tabs?.length ? state.tabs : initialTabs().tabs;
  const activeId = tabs.some((t) => t.id === state.active) ? state.active : tabs[0].id;
  const [selectRequest, setSelectRequest] = useState<{ hash: string; seq: number } | null>(null);

  const setFilter = (id: string, filter: LogFilter) => setState({ tabs: tabs.map((t) => (t.id === id ? { ...t, filter } : t)), active: activeId });
  const addTab = (filter: LogFilter = emptyFilter()) => {
    const id = newId();
    setState({ tabs: [...tabs, { id, filter }], active: id });
  };
  const closeTab = (id: string) => {
    const i = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    setState({ tabs: rest, active: id === activeId ? rest[Math.max(0, i - 1)].id : activeId });
  };

  // Requests from log.show / commit.details for this project.
  const requests = showRequests.use();
  const req = requests[root];
  useEffect(() => {
    if (!req) return;
    showRequests.set((m) => {
      const { [root]: _done, ...rest } = m;
      return rest;
    });
    if (req.branch || req.path) {
      const f = emptyFilter();
      if (req.branch) f.branches = [req.branch];
      if (req.path) f.paths = [req.path];
      setFilter(activeId, f);
    }
    if (req.hash) setSelectRequest({ hash: req.hash, seq: req.seq });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req?.seq]);

  return (
    <div className="log lg-view">
      <div className="lg-tabs" role="tablist">
        <span className="tool-title">Git</span>
        {tabs.map((t, i) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === activeId}
            className={`lg-tabbtn ${t.id === activeId ? "active" : ""}`}
            onMouseDown={() => setState({ tabs, active: t.id })}
            title={tabTitle(t, i)}
          >
            <span className="lg-tabname">{tabTitle(t, i)}</span>
            {i > 0 && (
              <button
                className="icon-btn lg-tabclose"
                aria-label="Close tab"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => closeTab(t.id)}
              >
                <Close size={10} />
              </button>
            )}
          </div>
        ))}
        <button className="icon-btn" title="New Log tab" onClick={() => addTab()}>
          <Plus size={12} />
        </button>
        <button
          className="icon-btn"
          title="More"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            showContextMenu({ clientX: r.left, clientY: r.bottom + 2 }, [
              { label: "Open New Log Tab", onClick: () => addTab() },
              hasAction("worktrees.open") && { label: "Worktrees…", onClick: () => runAction("worktrees.open", root) },
              hasAction("settings.open") && { separator: true },
              hasAction("settings.open") && { label: "Settings…", onClick: () => runAction("settings.open") },
            ]);
          }}
        >
          <ChevronDown size={12} />
        </button>
        <span className="spacer" />
        <button className="icon-btn" title="Hide" onClick={() => runAction("toolwindow.hide", root, "git")}>
          <Minimize size={14} />
        </button>
      </div>
      {tabs.map((t) => (
        <div key={t.id} className="lg-tabpane" style={{ display: t.id === activeId ? "flex" : "none" }}>
          <LogTab
            root={root}
            filter={t.filter}
            onFilterChange={(f) => setFilter(t.id, f)}
            onOpenTab={addTab}
            visible={visible && t.id === activeId}
            active={active}
            dark={dark}
            selectRequest={t.id === activeId ? selectRequest : null}
          />
        </div>
      ))}
    </div>
  );
}
