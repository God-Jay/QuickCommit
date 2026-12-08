import { useCallback, useEffect, useRef, useState } from "react";
import { FilesService, HistoryService } from "../../../bindings/quickcommit";
import { Status, type LineRevision, type PathChange, type PathRevision } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, registerAction, runAction } from "../../actions";
import { useRepoChanged } from "../../api";
import { baseName, formatDate } from "../../format";
import { Close, Refresh } from "../../icons";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { RevisionDiff, WORKTREE } from "../RevisionDiff";
import { copyText, FileListDiff, openFileListDiffDialog, openRevisionDiffDialog, showCommit } from "../files/dialogs";
import { showInViewer } from "../files/store";
import { listKeyNav, VirtualList, type VirtualListHandle } from "../files/VirtualList";
import { closeHistoryTab, historyStore, showHistory, type HistoryTab } from "./store";
import "./history.css";

/** history.file (root, path): Show History for a file or directory. */
registerAction("history.file", (root: string, path: string) => showHistory(root, typeof path === "string" ? path : ""));

interface Props {
  root: string;
  active: boolean;
  dark: boolean;
}

/** The History tool window: one tab per file, directory or line range. */
export function HistoryTool({ root, dark }: Props) {
  const state = historyStore(root).use();
  const tab = state.tabs.find((t) => t.id === state.active) ?? null;
  if (state.tabs.length === 0) {
    return (
      <div className="hf-history">
        <div className="toolbar">
          <span className="tool-title">History</span>
        </div>
        <div className="empty hf-empty muted">Use Show History on a file or folder (Project tree or viewer context menu).</div>
      </div>
    );
  }
  return (
    <div className="hf-history">
      <div className="toolbar hf-history-tabs" role="tablist">
        <span className="tool-title">History:</span>
        {state.tabs.map((t) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === state.active}
            className={`hf-htab ${t.id === state.active ? "active" : ""}`}
            title={tabTooltip(t)}
            onMouseDown={(e) => {
              if (e.button === 1) closeHistoryTab(root, t.id);
              else if (e.button === 0) historyStore(root).set((s) => ({ ...s, active: t.id }));
            }}
          >
            <span>{tabLabel(t)}</span>
            <button className="hf-tab-close" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => closeHistoryTab(root, t.id)}>
              <Close size={9} />
            </button>
          </div>
        ))}
      </div>
      {tab && (tab.kind === "lines" ? <LineHistoryView key={tab.id} root={root} tab={tab} dark={dark} /> : <PathHistoryView key={tab.id} root={root} tab={tab} dark={dark} />)}
    </div>
  );
}

function tabLabel(t: HistoryTab) {
  const name = t.path ? baseName(t.path) : "Project";
  return t.kind === "lines" ? `${name}:${t.start}${t.end !== t.start ? `–${t.end}` : ""}` : name;
}

function tabTooltip(t: HistoryTab) {
  return t.kind === "lines" ? `${t.path}, lines ${t.start}–${t.end}` : t.path || "The whole project";
}

function useWidth(key: string, initial: number): [number, (e: React.MouseEvent) => void] {
  const [w, setW] = usePersistentState(key, initial);
  const start = (e: React.MouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = w;
    const move = (ev: MouseEvent) => setW(Math.max(200, Math.min(window.innerWidth - 300, w0 + ev.clientX - x0)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return [w, start];
}

interface CommitLike {
  hash: string;
  author: string;
  email: string;
  time: number;
  subject: string;
}

function CommitList<T extends CommitLike>({
  items,
  sel,
  onSelect,
  onMenu,
  onMore,
  more,
}: {
  items: T[];
  sel: number;
  onSelect: (i: number) => void;
  onMenu: (e: React.MouseEvent, c: T) => void;
  onMore?: () => void;
  more?: boolean;
}) {
  const vl = useRef<VirtualListHandle>(null);
  return (
    <VirtualList
      ref={vl}
      className="hf-commits"
      role="listbox"
      ariaLabel="Commits"
      count={items.length + (more ? 1 : 0)}
      rowHeight={24}
      onScrollEnd={more ? onMore : undefined}
      onKeyDown={(e) => {
        const n = listKeyNav(e, sel, items.length);
        if (n !== null) {
          onSelect(n);
          vl.current?.scrollToIndex(n);
        }
      }}
      renderRow={(i, style) => {
        if (i >= items.length) {
          return (
            <div key="more" style={style} className="hf-row muted small">
              Loading more…
            </div>
          );
        }
        const c = items[i];
        return (
          <div
            key={c.hash}
            style={style}
            className={`hf-row hf-commit-row ${i === sel ? "selected" : ""}`}
            onMouseDown={() => onSelect(i)}
            onContextMenu={(e) => {
              onSelect(i);
              onMenu(e, c);
            }}
            title={`${c.hash}\n${c.author} <${c.email}>\n${new Date(c.time * 1000).toLocaleString()}\n\n${c.subject}`}
          >
            <span className="hf-subject">{c.subject}</span>
            <span className="muted hf-author">{c.author}</span>
            <span className="muted hf-date">{formatDate(c.time)}</span>
            <span className="hf-hash">{c.hash.slice(0, 8)}</span>
          </div>
        );
      }}
    />
  );
}

const PAGE = 300;

// ---- file or directory history -----------------------------------------------

function PathHistoryView({ root, tab, dark }: { root: string; tab: HistoryTab; dark: boolean }) {
  const [revs, setRevs] = useState<PathRevision[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selHash, setSelHash] = useState<string | null>(null);
  const [width, startResize] = useWidth("qc.hf.historyListWidth", 460);
  const loadingMore = useRef(false);
  const isDir = tab.kind === "dir";

  const load = useCallback(async () => {
    try {
      const h = await HistoryService.FileHistory(root, tab.path, 0, PAGE);
      const list = h?.revisions ?? [];
      setRevs(list);
      setMore(!!h?.more);
      setError(null);
      setSelHash((cur) => (cur && list.some((r) => r.hash === cur) ? cur : (list[0]?.hash ?? null)));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root, tab.path]);

  useEffect(() => {
    load();
  }, [load]);
  useRepoChanged(root, load);

  const loadMore = async () => {
    if (loadingMore.current || !revs) return;
    loadingMore.current = true;
    try {
      const h = await HistoryService.FileHistory(root, tab.path, revs.length, PAGE);
      setRevs((cur) => [...(cur ?? []), ...(h?.revisions ?? [])]);
      setMore(!!h?.more);
    } catch (err) {
      notifyError("Could not load more history", err);
      setMore(false);
    } finally {
      loadingMore.current = false;
    }
  };

  const sel = revs ? revs.findIndex((r) => r.hash === selHash) : -1;
  const cur = revs?.[sel];

  const compareWithLocal = async (r: PathRevision) => {
    if (!isDir) {
      openRevisionDiffDialog(root, { path: tab.path, oldPath: r.path && r.path !== tab.path ? r.path : undefined, from: r.hash, to: WORKTREE });
      return;
    }
    try {
      const files = (await FilesService.ChangedFiles(root, r.hash, WORKTREE, tab.path)) ?? [];
      openFileListDiffDialog(root, `${tab.path || "Project"}: ${r.hash.slice(0, 8)} → Local`, files, r.hash, WORKTREE);
    } catch (err) {
      notifyError("Compare with Local failed", err);
    }
  };

  const menu = (e: React.MouseEvent, r: PathRevision) => {
    const parent = r.parents?.[0] ?? "";
    const items: (MenuItem | false)[] = [
      !isDir && { label: "Show Diff", onClick: () => openRevisionDiffDialog(root, { path: r.path, oldPath: r.oldPath || undefined, from: parent, to: r.hash }) },
      { label: "Compare with Local", onClick: () => compareWithLocal(r) },
      !isDir && { label: "Open Revision", disabled: r.status === Status.StatusDeleted, onClick: () => showInViewer(root, r.path, { rev: r.hash }) },
      !isDir && { label: "Annotate Revision", disabled: r.status === Status.StatusDeleted, onClick: () => showInViewer(root, r.path, { rev: r.hash, annotate: true }) },
      { separator: true },
      { label: "Show Commit Details", onClick: () => showCommit(root, r.hash, r.subject) },
      hasAction("log.show") && { label: "Show in Log", onClick: () => runAction("log.show", root, { hash: r.hash }) },
      { label: "Copy Revision Number", onClick: () => copyText(r.hash, "Revision copied") },
    ];
    showContextMenu(e, items);
  };

  if (error) return <div className="empty error-text hf-empty">{error}</div>;
  if (!revs) return <div className="empty hf-empty muted">Loading…</div>;
  if (revs.length === 0) return <div className="empty hf-empty muted">No commits {tab.path ? `touch ${tab.path}` : "yet"}</div>;

  return (
    <div className="hf-history-body">
      <div className="hf-history-list" style={{ width }}>
        <div className="hf-history-head small muted">
          <span>
            {revs.length}
            {more ? "+" : ""} commits · {tab.path || "whole project"}
            {!isDir && " · follows renames"}
          </span>
          <span className="spacer" />
          <button className="icon-btn" title="Refresh" onClick={load}>
            <Refresh size={12} />
          </button>
        </div>
        <CommitList items={revs} sel={sel} onSelect={(i) => setSelHash(revs[i]?.hash ?? null)} onMenu={menu} more={more} onMore={loadMore} />
      </div>
      <div className="splitter" onMouseDown={startResize} />
      <div className="hf-history-detail">
        {cur && (
          <>
            <div className="hf-history-head small">
              <span className="hf-hash">{cur.hash.slice(0, 8)}</span>
              <span className="hf-detail-subject" title={cur.subject}>
                {cur.subject}
              </span>
              {!isDir && cur.oldPath && <span className="muted">renamed from {cur.oldPath}</span>}
              <span className="spacer" />
              <button className="small-btn" onClick={() => compareWithLocal(cur)}>
                Compare with Local
              </button>
              <button className="small-btn" onClick={() => showCommit(root, cur.hash, cur.subject)}>
                Details
              </button>
            </div>
            {isDir ? (
              <DirCommitFiles root={root} rev={cur} dir={tab.path} dark={dark} />
            ) : (
              <RevisionDiff root={root} path={cur.path || tab.path} oldPath={cur.oldPath || undefined} from={cur.status === Status.StatusAdded ? "" : (cur.parents?.[0] ?? "")} to={cur.hash} dark={dark} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function DirCommitFiles({ root, rev, dir, dark }: { root: string; rev: PathRevision; dir: string; dark: boolean }) {
  const [files, setFiles] = useState<PathChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    setFiles(null);
    HistoryService.CommitChanges(root, rev.hash, dir)
      .then((f) => !stale && setFiles(f ?? []))
      .catch((err) => !stale && setError(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, rev.hash, dir]);
  if (error) return <div className="empty error-text hf-empty">{error}</div>;
  if (!files) return <div className="empty hf-empty muted">Loading…</div>;
  return <FileListDiff root={root} files={files} from={rev.parents?.[0] ?? ""} to={rev.hash} dark={dark} empty={`No changes under ${dir || "the project"} (merge commit?)`} />;
}

// ---- history for selection ---------------------------------------------------

function LineHistoryView({ root, tab, dark }: { root: string; tab: HistoryTab; dark: boolean }) {
  const [revs, setRevs] = useState<LineRevision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const [whole, setWhole] = usePersistentState("qc.hf.lineHistoryWholeFile", false);
  const [width, startResize] = useWidth("qc.hf.historyListWidth", 460);

  useEffect(() => {
    let stale = false;
    HistoryService.LineHistory(root, tab.path, tab.start ?? 1, tab.end ?? 1)
      .then((r) => {
        if (stale) return;
        setRevs(r ?? []);
        setSel(0);
      })
      .catch((err) => !stale && setError(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, tab.path, tab.start, tab.end]);

  const menu = (e: React.MouseEvent, r: LineRevision) =>
    showContextMenu(e, [
      { label: "Show Diff", onClick: () => openRevisionDiffDialog(root, { path: r.path, oldPath: r.oldPath || undefined, from: r.parents?.[0] ?? "", to: r.hash }) },
      { label: "Compare with Local", onClick: () => openRevisionDiffDialog(root, { path: tab.path, oldPath: r.path !== tab.path ? r.path : undefined, from: r.hash, to: WORKTREE }) },
      { label: "Annotate Revision", onClick: () => showInViewer(root, r.path, { rev: r.hash, annotate: true }) },
      { separator: true },
      { label: "Show Commit Details", onClick: () => showCommit(root, r.hash, r.subject) },
      hasAction("log.show") && { label: "Show in Log", onClick: () => runAction("log.show", root, { hash: r.hash }) },
      { label: "Copy Revision Number", onClick: () => copyText(r.hash, "Revision copied") },
    ]);

  if (error) return <div className="empty error-text hf-empty">{error}</div>;
  if (!revs) return <div className="empty hf-empty muted">Loading…</div>;
  if (revs.length === 0) return <div className="empty hf-empty muted">No commits changed these lines</div>;
  const cur = revs[Math.min(sel, revs.length - 1)];

  return (
    <div className="hf-history-body">
      <div className="hf-history-list" style={{ width }}>
        <div className="hf-history-head small muted">
          {revs.length} commits · {tab.path} lines {tab.start}–{tab.end}
        </div>
        <CommitList items={revs} sel={sel} onSelect={setSel} onMenu={menu} />
      </div>
      <div className="splitter" onMouseDown={startResize} />
      <div className="hf-history-detail">
        <div className="hf-history-head small">
          <span className="hf-hash">{cur.hash.slice(0, 8)}</span>
          <span className="hf-detail-subject" title={cur.subject}>
            {cur.subject}
          </span>
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> Whole file
          </label>
          <button className="small-btn" onClick={() => showCommit(root, cur.hash, cur.subject)}>
            Details
          </button>
        </div>
        {whole ? (
          <RevisionDiff root={root} path={cur.path} oldPath={cur.oldPath || undefined} from={cur.parents?.[0] ?? ""} to={cur.hash} dark={dark} />
        ) : (
          <PatchView patch={cur.patch} />
        )}
      </div>
    </div>
  );
}

/** A unified diff, coloured. */
function PatchView({ patch }: { patch: string }) {
  const lines = patch.replace(/\n$/, "").split("\n");
  let inHunk = false;
  return (
    <pre className="hf-patch">
      {lines.map((l, i) => {
        let cls = "";
        if (l.startsWith("@@")) {
          inHunk = true;
          cls = "hunk";
        } else if (!inHunk) cls = "meta";
        else if (l.startsWith("+")) cls = "add";
        else if (l.startsWith("-")) cls = "del";
        return (
          <div key={i} className={`hf-patch-line ${cls}`}>
            {l || " "}
          </div>
        );
      })}
    </pre>
  );
}
