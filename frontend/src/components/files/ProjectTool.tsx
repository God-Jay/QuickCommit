import { useEffect, useMemo, useRef, useState } from "react";
import { FilesService } from "../../../bindings/quickcommit";
import { CollapseAll, Close, ExpandAll, Filter, Refresh } from "../../icons";
import { formatSince, showTimeFilterMenu, useSince } from "../changes/timeFilter";
import "../changes/changes.css";
import { hotkeyLabel } from "../../hotkeys";
import { showContextMenu } from "../../ui/ContextMenu";
import { errorMessage, usePersistentState } from "../../util";
import { showHistory } from "../history/store";
import { copyText, joinPath, openInTerminal, reveal, revealLabel, revLabel, terminalLabel } from "./dialogs";
import { FileTree, inHiddenDotDir } from "./FileTree";
import { FileViewer } from "./FileViewer";
import { isBinaryMedia } from "./media";
import { MediaViewer } from "./MediaViewer";
import { DotFolderIcon, LocateIcon, PreviewIcon, SearchIcon, SplitViewIcon, TextViewIcon } from "./icons";
import { openFindInFiles } from "./FindInFiles";
import { openGoToFile } from "./QuickOpen";
import {
  allDirs,
  closeViewerTabs,
  COLLAPSE_ALL_KEY,
  EXPAND_ALL_KEY,
  filesStore,
  getFileList,
  hasPreview,
  parentDirs,
  setAnnotate,
  setViewMode,
  setShowDotDirs,
  treeSelection,
  useFileList,
  useShowDotDirs,
  viewMode,
  type FileList,
  type ViewMode,
  type ViewerTab,
} from "./store";
import { runAction } from "../../actions";
import "./actions";
import "./files.css";

interface Props {
  root: string;
  rootName: string;
  /** Visible in the active project tab. */
  active: boolean;
  dark: boolean;
}

/** The Project tool window: the file tree and a read-only editor area with tabs. */
export function ProjectTool({ root, rootName, active, dark }: Props) {
  const store = filesStore(root);
  const state = store.use();
  const { list, error, reload } = useFileList(root);
  const [treeWidth, setTreeWidth] = usePersistentState("qc.hf.treeWidth", 300);
  const [showDotDirs, setShowDotDirs] = useShowDotDirs();
  const activeTab = state.tabs.find((t) => t.key === state.active) ?? null;
  const revealHere = (path: string, isDir: boolean) => revealInTree(root, path, isDir, showDotDirs, list?.files.trackedDotDirs ?? []);
  const [since, setSince] = useSince(root); // shared with Local Changes
  const { shown, changedCount, filterError } = useTimeFilter(root, list, since, showDotDirs);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeWidth;
    const move = (ev: MouseEvent) => setTreeWidth(Math.max(160, Math.min(window.innerWidth - 300, startW + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const selectOpened = () => {
    if (activeTab && !activeTab.rev) revealHere(activeTab.path, false);
  };

  return (
    <div className="hf-project">
      <div className="hf-tree-pane" style={{ width: treeWidth }}>
        <div className="toolbar">
          <span className="tool-title">Project</span>
          <span className="spacer" />
          <button className="icon-btn" title={`Go to File (${hotkeyLabel("mod+shift+o")})`} onClick={() => openGoToFile(root)}>
            <SearchIcon />
          </button>
          <button className="icon-btn" title="Select Opened File" disabled={!activeTab || !!activeTab.rev} onClick={selectOpened}>
            <LocateIcon />
          </button>
          <button className="icon-btn" title={`Expand All (${hotkeyLabel(EXPAND_ALL_KEY)})`} disabled={!list} onClick={() => list && store.set((s) => ({ ...s, expanded: allDirs(list) }))}>
            <ExpandAll />
          </button>
          <button className="icon-btn" title={`Collapse All (${hotkeyLabel(COLLAPSE_ALL_KEY)})`} onClick={() => store.set((s) => ({ ...s, expanded: new Set([""]) }))}>
            <CollapseAll />
          </button>
          <button
            className={`icon-btn ${showDotDirs ? "active" : ""}`}
            title={
              showDotDirs
                ? `Hide Folders Starting with “.” (except those with tracked files)${list?.files.ignoredTruncated ? " (ignored ones: only the first 20,000 files are listed)" : ""}`
                : "Show Folders Starting with “.” (ignored ones included)"
            }
            aria-pressed={showDotDirs}
            onClick={() => setShowDotDirs(!showDotDirs)}
          >
            <DotFolderIcon />
          </button>
          <button
            className={`icon-btn ${since !== null ? "active" : ""}`}
            title={since !== null ? `Showing files changed since ${formatSince(since)}` : "Show only files changed since…"}
            aria-pressed={since !== null}
            onClick={(e) => showTimeFilterMenu(e.currentTarget, since, setSince)}
          >
            <Filter />
          </button>
          <button className="icon-btn" title="Refresh" onClick={reload}>
            <Refresh />
          </button>
        </div>
        {since !== null && (
          <div className="qc-time-filter" role="status">
            <span>
              Changed since <strong>{formatSince(since)}</strong>
              {changedCount !== null && (
                <span className="muted">
                  {" "}
                  · {changedCount} {changedCount === 1 ? "file" : "files"}
                </span>
              )}
            </span>
            <span className="spacer" />
            <button className="link" onClick={(e) => showTimeFilterMenu(e.currentTarget, since, setSince)}>
              Change
            </button>
            <button className="link qc-show-all" onClick={() => setSince(null)}>
              Show All
            </button>
          </div>
        )}
        {error || filterError ? (
          <div className="empty error-text hf-empty">{error || filterError}</div>
        ) : !shown ? (
          <div className="empty hf-empty muted">Loading…</div>
        ) : since !== null && changedCount === 0 ? (
          <div className="empty hf-empty muted">No files changed since {formatSince(since)}</div>
        ) : (
          <FileTree root={root} rootName={rootName} list={shown} selected={state.treeSelected} selection={treeSelection(state)} expanded={state.expanded} revealNonce={state.treeRevealNonce} dark={dark} showDotDirs={showDotDirs} />
        )}
      </div>
      <div className="splitter" onMouseDown={startResize} />
      <EditorArea root={root} rootName={rootName} active={active} dark={dark} onReveal={revealHere} />
    </div>
  );
}

/** Selects a path in the tree, showing "." folders if it is inside a hidden one: asked for, so it should be found. */
function revealInTree(root: string, path: string, isDir: boolean, showDotDirs: boolean, trackedDotDirs: string[]) {
  if (!showDotDirs && inHiddenDotDir(path, isDir, trackedDotDirs)) setShowDotDirs(true);
  filesStore(root).set((s) => {
    const expanded = new Set(s.expanded);
    for (const d of parentDirs(path)) expanded.add(d);
    return { ...s, expanded, treeSelected: path, treeMulti: [path], treeRevealNonce: s.treeRevealNonce + 1 };
  });
}

/**
 * The open files without the tree: what fills a project tab while no left
 * tool window is open, so hiding the Project tree keeps the editor.
 */
export function ProjectEditor({ root, rootName, active, dark }: Props) {
  const [showDotDirs] = useShowDotDirs();
  const showTree = () => runAction("toolwindow.show", root, "project");
  const reveal = async (path: string, isDir: boolean) => {
    showTree();
    const list = await getFileList(root).catch(() => null);
    // After the tree has mounted, so it scrolls to the path.
    setTimeout(() => revealInTree(root, path, isDir, showDotDirs, list?.files.trackedDotDirs ?? []), 0);
  };
  return (
    <div className="hf-project">
      <EditorArea root={root} rootName={rootName} active={active} dark={dark} onReveal={reveal} onShowTree={showTree} />
    </div>
  );
}

interface EditorAreaProps {
  root: string;
  rootName: string;
  active: boolean;
  dark: boolean;
  onReveal: (path: string, isDir: boolean) => void;
  /** Set while the tree is hidden: offered in place of "double-click a file in the tree". */
  onShowTree?: () => void;
}

/** The editor tabs, breadcrumb and viewer of the open files. */
function EditorArea({ root, rootName, active, dark, onReveal, onShowTree }: EditorAreaProps) {
  const state = filesStore(root).use();
  const activeTab = state.tabs.find((t) => t.key === state.active) ?? null;
  return (
    <div className="hf-editor-area">
      {state.tabs.length === 0 ? (
        <div className="hf-editor-empty muted">
          <div>No file is open</div>
          <div className="small">
            {onShowTree ? (
              <>
                <button className="link" onClick={onShowTree}>
                  Project {hotkeyLabel("mod+1")}
                </button>{" "}
                ·{" "}
              </>
            ) : (
              "Double-click a file in the tree · "
            )}
            Go to File {hotkeyLabel("mod+shift+o")} · Recent Files {hotkeyLabel("mod+e")} · Find in Files{" "}
            <button className="link" onClick={() => openFindInFiles(root)}>
              {hotkeyLabel("mod+shift+f")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <EditorTabs root={root} tabs={state.tabs} active={state.active} />
          {activeTab && <Breadcrumb root={root} rootName={rootName} tab={activeTab} onReveal={onReveal} />}
          {activeTab && isBinaryMedia(activeTab.path) && <MediaViewer key={activeTab.key} root={root} tab={activeTab} />}
          {activeTab && !isBinaryMedia(activeTab.path) && (
            <FileViewer
              key={activeTab.key}
              root={root}
              tab={activeTab}
              dark={dark}
              active={active}
              reveal={state.reveal && state.reveal.key === activeTab.key ? state.reveal : null}
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * The file list the tree shows: with a time filter, only the files changed on
 * disk since then (asked of the backend again whenever the list reloads).
 * Each new filter opens the folders holding its files.
 */
function useTimeFilter(root: string, list: FileList | null, since: number | null, dotDirs: boolean) {
  const [changed, setChanged] = useState<{ since: number; paths: string[] } | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);
  const expandedFor = useRef<number | null>(null);
  useEffect(() => {
    setFilterError(null);
    if (since === null || !list) {
      setChanged(null);
      expandedFor.current = null;
      return;
    }
    let stale = false;
    FilesService.ChangedSince(root, since, dotDirs)
      .then((paths) => {
        if (stale) return;
        const p = paths ?? [];
        setChanged({ since, paths: p });
        if (expandedFor.current !== since) {
          expandedFor.current = since;
          filesStore(root).set((s) => {
            const expanded = new Set(s.expanded);
            for (const f of p) for (const d of parentDirs(f)) expanded.add(d);
            return { ...s, expanded };
          });
        }
      })
      .catch((err) => !stale && setFilterError(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, list, since, dotDirs]);
  const current = since !== null && changed?.since === since ? changed.paths : null;
  const shown = useMemo<FileList | null>(() => {
    if (!list || since === null) return list;
    if (!current) return null; // still asking
    return { ...list, files: { ...list.files, files: current, submodules: [] } };
  }, [list, since, current]);
  return { shown, changedCount: current ? current.length : null, filterError };
}

function tabTitle(t: ViewerTab) {
  const name = t.path.slice(t.path.lastIndexOf("/") + 1);
  return t.rev ? `${name} @ ${revLabel(t.rev)}` : name;
}

function EditorTabs({ root, tabs, active }: { root: string; tabs: ViewerTab[]; active: string | null }) {
  const store = filesStore(root);
  const strip = useRef<HTMLDivElement>(null);
  const menu = (e: React.MouseEvent, t: ViewerTab) =>
    showContextMenu(e, [
      { label: "Close", onClick: () => closeViewerTabs(root, [t.key]) },
      { label: "Close Other Tabs", disabled: tabs.length < 2, onClick: () => closeViewerTabs(root, tabs.filter((x) => x.key !== t.key).map((x) => x.key)) },
      { label: "Close All Tabs", onClick: () => closeViewerTabs(root, tabs.map((x) => x.key)) },
      { separator: true },
      !isBinaryMedia(t.path) && { label: t.annotate ? "Close Annotations" : "Annotate", onClick: () => setAnnotate(root, t.key, !t.annotate) },
      { label: "Show History", onClick: () => showHistory(root, t.path) },
      { separator: true },
      { label: "Copy Path", onClick: () => copyText(joinPath(root, t.path), "Path copied") },
      { label: "Copy Relative Path", onClick: () => copyText(t.path, "Path copied") },
      !t.rev && { label: revealLabel, onClick: () => reveal(root, t.path) },
      !t.rev && { label: terminalLabel, onClick: () => openInTerminal(root, t.path) },
    ]);
  return (
    <div
      className="hf-tabs"
      ref={strip}
      role="tablist"
      onWheel={(e) => {
        if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current.scrollLeft += e.deltaY;
      }}
    >
      {tabs.map((t) => (
        <div
          key={t.key}
          role="tab"
          aria-selected={t.key === active}
          className={`hf-tab ${t.key === active ? "active" : ""}`}
          title={t.rev ? `${t.path} at ${t.rev}` : t.path}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              closeViewerTabs(root, [t.key]);
            } else if (e.button === 0) store.set((s) => ({ ...s, active: t.key }));
          }}
          onContextMenu={(e) => menu(e, t)}
        >
          <span className="hf-tab-name">{tabTitle(t)}</span>
          {t.annotate && !isBinaryMedia(t.path) && <span className="hf-tab-badge" title="Annotated">A</span>}
          <button
            className="hf-tab-close"
            aria-label="Close"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => closeViewerTabs(root, [t.key])}
          >
            <Close size={9} />
          </button>
        </div>
      ))}
    </div>
  );
}

function Breadcrumb({ root, rootName, tab, onReveal }: { root: string; rootName: string; tab: ViewerTab; onReveal: (path: string, isDir: boolean) => void }) {
  const parts = tab.path.split("/");
  return (
    <div className="hf-breadcrumb small">
      <button className="hf-crumb" onClick={() => onReveal("", true)}>
        {rootName}
      </button>
      {parts.map((p, i) => {
        const path = parts.slice(0, i + 1).join("/");
        return (
          <span key={path} className="hf-crumb-item">
            <span className="hf-crumb-sep">›</span>
            <button className={`hf-crumb ${i === parts.length - 1 ? "last" : ""}`} onClick={() => onReveal(path, i < parts.length - 1)}>
              {p}
            </button>
          </span>
        );
      })}
      {tab.rev && <span className="hf-rev-badge">{revLabel(tab.rev)}</span>}
      <span className="spacer" />
      {!isBinaryMedia(tab.path) && (
        <button className="link small" onClick={() => setAnnotate(root, tab.key, !tab.annotate)}>
          {tab.annotate ? "Close Annotations" : "Annotate"}
        </button>
      )}
      {hasPreview(tab.path) && <ViewModes root={root} tab={tab} />}
    </div>
  );
}

const VIEW_MODES: { view: ViewMode; label: string; icon: React.ReactNode }[] = [
  { view: "text", label: "Text Only", icon: <TextViewIcon /> },
  { view: "split", label: "Text and Preview", icon: <SplitViewIcon /> },
  { view: "preview", label: "Preview Only", icon: <PreviewIcon /> },
];

/** Text, side by side, or preview: for Markdown and SVG files. */
function ViewModes({ root, tab }: { root: string; tab: ViewerTab }) {
  const current = viewMode(tab);
  return (
    <span className="hf-md-views" role="radiogroup" aria-label="View">
      {VIEW_MODES.map((v) => (
        <button
          key={v.view}
          className={`icon-btn ${current === v.view ? "active" : ""}`}
          role="radio"
          aria-checked={current === v.view}
          title={v.label}
          onClick={() => setViewMode(root, tab.key, v.view)}
        >
          {v.icon}
        </button>
      ))}
    </span>
  );
}
