import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitService } from "../../bindings/quickcommit";
import type { BranchInfo, Change, CommitResult } from "../../bindings/quickcommit/internal/git/models";
import { useRepoChanged } from "../api";
import { ChangesTree } from "./ChangesTree";
import { DiffView, type DiffViewHandle } from "./DiffView";
import { CollapseAll, ExpandAll, FolderTree, Refresh } from "../icons";
import { allContainerIds, buildTree, checkedByDefault, isCheckable, visibleRows, type Grouping } from "../tree";
import { errorMessage, isMac, usePersistentState } from "../util";

const SUBJECT_LIMIT = 72;

interface Props {
  root: string;
  /**
   * "dialog": the modal commit window; Cancel and a successful commit close it.
   * "tool": the Commit tool window inside a project tab; it stays open.
   */
  mode: "dialog" | "tool";
  /** Only the active tab reacts to keyboard shortcuts. */
  active: boolean;
  dark: boolean;
  /** Dialog mode: close the window. */
  onClose?: () => void;
  onCommitted?: (res: CommitResult) => void;
}

/** Changes tree, diff preview and commit message: the core of both commit UIs. */
export function CommitWorkspace({ root, mode, active, dark, onClose, onCommitted }: Props) {
  const [changes, setChanges] = useState<Change[]>([]);
  const [branch, setBranch] = useState<BranchInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [grouping, setGrouping] = usePersistentState<Grouping>("qc.grouping", "directory");
  const [leftWidth, setLeftWidth] = usePersistentState(`qc.leftWidth.${mode}`, 420);

  const draftKey = `qc.draft:${root}`;
  const [message, setMessage] = useState(() => localStorage.getItem(draftKey) ?? "");
  const [amend, setAmend] = useState(false);
  const amendPrefill = useRef<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const knownPaths = useRef<Set<string>>(new Set());
  const diffRef = useRef<DiffViewHandle>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(false);

  // ---- loading -----------------------------------------------------------

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const snap = await GitService.Snapshot(root);
      if (!snap) return;
      const list = snap.changes ?? [];
      setChanges(list);
      setBranch(snap.branch);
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
      setLoadError(null);
      setLoaded(true);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      busy.current = false;
    }
  }, [root]);

  useEffect(() => {
    refresh();
    if (mode === "dialog") messageRef.current?.focus();
  }, [refresh, mode]);

  useRepoChanged(root, refresh);

  useEffect(() => {
    const onFocus = () => !committing && refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [committing, refresh]);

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
  const hasHead = !!branch?.oid;

  // ---- message & commit --------------------------------------------------

  useEffect(() => {
    if (message && message !== amendPrefill.current) localStorage.setItem(draftKey, message);
    else localStorage.removeItem(draftKey);
  }, [draftKey, message]);

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    setCommitError(null);
    if (on && message.trim() === "") {
      try {
        const last = await GitService.LastCommitMessage(root);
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
    setNotice(null);
    try {
      const paths = checkablePaths.filter((p) => checked.has(p));
      const res = await GitService.Commit(root, { message, paths, amend });
      localStorage.removeItem(draftKey);
      if (res) onCommitted?.(res);
      if (mode === "dialog") {
        onClose?.();
        return;
      }
      setMessage("");
      setAmend(false);
      amendPrefill.current = null;
      if (res) setNotice(`Committed ${res.hash.slice(0, 8)}: ${res.subject}${res.warning ? ` (${res.warning})` : ""}`);
    } catch (err) {
      setCommitError(errorMessage(err));
    } finally {
      setCommitting(false);
      refresh();
    }
  }, [canCommit, checkablePaths, checked, root, message, amend, draftKey, mode, onClose, onCommitted, refresh]);

  // ---- shortcuts ---------------------------------------------------------

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (mod && e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape" && mode === "dialog") {
        // Let Monaco close its own widgets (find, etc.) first.
        if (e.defaultPrevented || (e.target as HTMLElement)?.closest?.(".monaco-editor")) return;
        e.preventDefault();
        onClose?.();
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
  }, [active, mode, commit, onClose, refresh]);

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

  const subject = message.split("\n", 1)[0];
  const subjectTooLong = subject.length > SUBJECT_LIMIT;
  const branchLabel = branch ? (branch.detached ? `detached at ${branch.oid.slice(0, 8)}` : branch.head) : "";

  return (
    <div className={`commit-workspace mode-${mode}`}>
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

          <div className="tree-wrap">
            {loadError ? (
              <div className="empty error-text">{loadError}</div>
            ) : loaded && changes.length === 0 ? (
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
                <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} disabled={!hasHead} />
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
            {mode === "tool" && (
              <div className="tool-commit-bar">
                <span className="selection">
                  {selectedCount} of {checkablePaths.length} selected
                </span>
                <span className="spacer" />
                <button className="primary" onClick={commit} disabled={!canCommit} title={`${isMac ? "⌘" : "Ctrl+"}Enter`}>
                  {committing ? "Committing…" : amend ? "Amend Commit" : "Commit"}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="splitter" onMouseDown={startResize} />

        <DiffView ref={diffRef} root={root} change={selectedChange} version={version} dark={dark} />
      </div>

      {commitError && (
        <div className="commit-error" role="alert">
          <pre>{commitError}</pre>
          <button className="icon-btn" title="Dismiss" onClick={() => setCommitError(null)}>
            ✕
          </button>
        </div>
      )}
      {notice && !commitError && (
        <div className="commit-notice" role="status">
          <span>{notice}</span>
          <button className="icon-btn" title="Dismiss" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      )}

      {mode === "dialog" && (
        <footer className="bottom-bar">
          <span className="repo-info" title={root}>
            <strong>{root.slice(root.lastIndexOf("/") + 1)}</strong>
            {branchLabel && <span className="branch">{branchLabel}</span>}
          </span>
          <span className="selection">
            {selectedCount} of {checkablePaths.length} {checkablePaths.length === 1 ? "file" : "files"} selected
          </span>
          <span className="spacer" />
          <button onClick={onClose} disabled={committing}>
            Cancel
          </button>
          <button className="primary" onClick={commit} disabled={!canCommit} title={`${isMac ? "⌘" : "Ctrl+"}Enter`}>
            {committing ? "Committing…" : amend ? "Amend Commit" : "Commit"}
          </button>
        </footer>
      )}
    </div>
  );
}
