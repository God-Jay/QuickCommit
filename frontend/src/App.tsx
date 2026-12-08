import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Application, Window } from "@wailsio/runtime";
import { GitService, type RepoInfo } from "../bindings/quickcommit";
import type { Change } from "../bindings/quickcommit/internal/git/models";
import { ChangesTree } from "./components/ChangesTree";
import { DiffView, type DiffViewHandle } from "./components/DiffView";
import { CollapseAll, ExpandAll, FolderTree, Refresh } from "./icons";
import { allContainerIds, buildTree, checkedByDefault, isCheckable, visibleRows, type Grouping } from "./tree";
import { errorMessage, isMac, usePersistentState, usePrefersDark } from "./util";

const SUBJECT_LIMIT = 72;

export default function App() {
  const dark = usePrefersDark();
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const [changes, setChanges] = useState<Change[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [version, setVersion] = useState(0);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [grouping, setGrouping] = usePersistentState<Grouping>("qc.grouping", "directory");
  const [leftWidth, setLeftWidth] = usePersistentState("qc.leftWidth", 420);

  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const amendPrefill = useRef<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);

  const knownPaths = useRef<Set<string>>(new Set());
  const diffRef = useRef<DiffViewHandle>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const treeWrapRef = useRef<HTMLDivElement>(null);

  const draftKey = repo ? `qc.draft:${repo.root}` : null;

  // ---- loading -----------------------------------------------------------

  const refresh = useCallback(async () => {
    try {
      const list = (await GitService.Status()) ?? [];
      setChanges(list);
      // Keep the user's choices; new tracked changes start checked, new unversioned files don't.
      // Snapshot the known paths now: the updater below runs later, after the ref is replaced.
      const known = knownPaths.current;
      setChecked((prev) => {
        const next = new Set<string>();
        for (const c of list) {
          if (!isCheckable(c)) continue;
          const isNew = !known.has(c.path);
          if (isNew ? checkedByDefault(c) : prev.has(c.path)) next.add(c.path);
        }
        return next;
      });
      knownPaths.current = new Set(list.map((c) => c.path));
      setVersion((v) => v + 1);
      setLoaded(true);
    } catch (err) {
      setCommitError(errorMessage(err));
    }
  }, []);

  const openRepo = useCallback(
    async (info: RepoInfo) => {
      setRepo(info);
      setOpenError(null);
      knownPaths.current = new Set();
      setSelectedId(null);
      setMessage(localStorage.getItem(`qc.draft:${info.root}`) ?? "");
      Window.SetTitle(`Commit Changes — ${info.name}${info.branch ? ` (${info.branch})` : ""}`).catch(() => {});
      await refresh();
      messageRef.current?.focus();
    },
    [refresh],
  );

  useEffect(() => {
    GitService.Repo()
      .then((info) => info && openRepo(info))
      .catch((err) => setOpenError(errorMessage(err)));
  }, [openRepo]);

  const chooseRepo = async () => {
    try {
      const info = await GitService.ChooseRepo();
      if (info) await openRepo(info);
    } catch (err) {
      setOpenError(errorMessage(err));
    }
  };

  // Re-read the working tree whenever the window comes back to the front.
  useEffect(() => {
    const onFocus = () => {
      if (repo && !committing) refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [repo, committing, refresh]);

  // ---- tree --------------------------------------------------------------

  const roots = useMemo(() => buildTree(changes, grouping), [changes, grouping]);
  const rows = useMemo(() => visibleRows(roots, collapsed), [roots, collapsed]);

  // Select the first file when nothing (or something gone) is selected.
  useEffect(() => {
    if (!loaded) return;
    if (selectedId && rows.some((r) => r.node.id === selectedId)) return;
    const firstFile = rows.find((r) => r.node.kind === "file");
    setSelectedId(firstFile?.node.id ?? rows[0]?.node.id ?? null);
  }, [rows, selectedId, loaded]);

  const selectedChange = useMemo(() => rows.find((r) => r.node.id === selectedId)?.node.change ?? null, [rows, selectedId]);

  const toggleCheck = useCallback((paths: string[], check: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const p of paths) {
        if (check) next.add(p);
        else next.delete(p);
      }
      return next;
    });
  }, []);

  const toggleCollapse = useCallback((id: string, collapse?: boolean) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      const shouldCollapse = collapse ?? !prev.has(id);
      if (shouldCollapse) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const checkablePaths = useMemo(() => changes.filter(isCheckable).map((c) => c.path), [changes]);
  const selectedCount = checkablePaths.filter((p) => checked.has(p)).length;

  // ---- message & commit --------------------------------------------------

  useEffect(() => {
    if (!draftKey) return;
    if (message && message !== amendPrefill.current) localStorage.setItem(draftKey, message);
    else localStorage.removeItem(draftKey);
  }, [draftKey, message]);

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    setCommitError(null);
    if (on && message.trim() === "") {
      try {
        const last = await GitService.LastCommitMessage();
        amendPrefill.current = last;
        setMessage(last);
      } catch (err) {
        setCommitError(errorMessage(err));
      }
    } else if (!on && message === amendPrefill.current) {
      setMessage("");
      amendPrefill.current = null;
    }
  };

  const canCommit = !committing && message.trim() !== "" && (selectedCount > 0 || amend);

  const commit = useCallback(async () => {
    if (!canCommit) return;
    setCommitting(true);
    setCommitError(null);
    try {
      const paths = checkablePaths.filter((p) => checked.has(p));
      await GitService.Commit({ message, paths, amend });
      if (draftKey) localStorage.removeItem(draftKey);
      await Application.Quit();
    } catch (err) {
      setCommitError(errorMessage(err));
      setCommitting(false);
      refresh();
    }
  }, [canCommit, checkablePaths, checked, message, amend, draftKey, refresh]);

  const cancel = useCallback(() => {
    Application.Quit();
  }, []);

  // ---- global shortcuts --------------------------------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (mod && e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        // Let Monaco close its own widgets (find, etc.) first.
        if (e.defaultPrevented || (e.target as HTMLElement)?.closest?.(".monaco-editor")) return;
        e.preventDefault();
        cancel();
      } else if (e.key === "F7") {
        e.preventDefault();
        diffRef.current?.goToDiff(e.shiftKey ? "previous" : "next");
      } else if ((mod && e.key.toLowerCase() === "r") || e.key === "F5") {
        e.preventDefault();
        refresh();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commit, cancel, refresh]);

  // ---- splitter ----------------------------------------------------------

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    const move = (ev: MouseEvent) => setLeftWidth(Math.max(260, Math.min(window.innerWidth - 320, startW + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // ---- render ------------------------------------------------------------

  if (openError && !repo) {
    return (
      <div className="no-repo">
        <h1>No Git repository</h1>
        <p className="error-text">{openError}</p>
        <p>
          Run <code>quickcommit &lt;path&gt;</code> from a terminal, or pick a folder.
        </p>
        <div className="buttons">
          <button onClick={cancel}>Quit</button>
          <button className="primary" onClick={chooseRepo}>
            Choose Folder…
          </button>
        </div>
      </div>
    );
  }

  const subject = message.split("\n", 1)[0];
  const subjectTooLong = subject.length > SUBJECT_LIMIT;

  return (
    <div className="app">
      <div className="main">
        <div className="left" style={{ width: leftWidth }}>
          <div className="toolbar">
            <button className="icon-btn" title={`Refresh (${isMac ? "⌘R" : "Ctrl+R"})`} onClick={refresh}>
              <Refresh />
            </button>
            <button
              className={`icon-btn ${grouping === "directory" ? "active" : ""}`}
              title="Group by directory"
              onClick={() => setGrouping(grouping === "directory" ? "flat" : "directory")}
            >
              <FolderTree />
            </button>
            <span className="sep" />
            <button className="icon-btn" title="Expand all" onClick={() => setCollapsed(new Set())}>
              <ExpandAll />
            </button>
            <button className="icon-btn" title="Collapse all" onClick={() => setCollapsed(new Set(allContainerIds(roots).filter((id) => !id.startsWith("root:"))))}>
              <CollapseAll />
            </button>
          </div>

          <div className="tree-wrap" ref={treeWrapRef}>
            {loaded && changes.length === 0 ? (
              <div className="empty">No changes</div>
            ) : (
              <ChangesTree
                rows={rows}
                checked={checked}
                selectedId={selectedId}
                collapsed={collapsed}
                onSelect={setSelectedId}
                onToggleCheck={toggleCheck}
                onToggleCollapse={toggleCollapse}
              />
            )}
          </div>

          <div className="message-area">
            <div className="message-header">
              <label className="toggle">
                <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} disabled={!repo?.hasHead} />
                Amend
              </label>
              <span className={`subject-len ${subjectTooLong ? "warn" : ""}`} title={`Keep the first line under ${SUBJECT_LIMIT} characters`}>
                {subject.length > 0 && `${subject.length}`}
              </span>
            </div>
            <textarea
              ref={messageRef}
              className="message"
              placeholder="Commit Message"
              value={message}
              spellCheck
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>
        </div>

        <div className="splitter" onMouseDown={startResize} />

        <DiffView ref={diffRef} change={selectedChange} version={version} dark={dark} />
      </div>

      {commitError && (
        <div className="commit-error" role="alert">
          <pre>{commitError}</pre>
          <button className="icon-btn" title="Dismiss" onClick={() => setCommitError(null)}>
            ✕
          </button>
        </div>
      )}

      <footer className="bottom-bar">
        <span className="repo-info" title={repo?.root}>
          {repo && (
            <>
              <strong>{repo.name}</strong>
              {repo.branch && <span className="branch">{repo.branch}</span>}
            </>
          )}
        </span>
        <span className="selection">
          {selectedCount} of {checkablePaths.length} {checkablePaths.length === 1 ? "file" : "files"} selected
        </span>
        <span className="spacer" />
        <button onClick={cancel} disabled={committing}>
          Cancel
        </button>
        <button className="primary" onClick={commit} disabled={!canCommit} title={`${isMac ? "⌘" : "Ctrl+"}Enter`}>
          {committing ? "Committing…" : amend ? "Amend Commit" : "Commit"}
        </button>
      </footer>
    </div>
  );
}
