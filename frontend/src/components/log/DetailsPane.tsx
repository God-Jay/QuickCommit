import { useEffect, useRef, useState } from "react";
import { LogService } from "../../../bindings/quickcommit";
import { Status, type CommitDetail, type CommitFileChange, type LogRow } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { formatDate } from "../../format";
import { hotkeyLabel } from "../../hotkeys";
import { CollapseAll, ExpandAll } from "../../icons";
import { showContextMenu } from "../../ui/ContextMenu";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { openChanges, prepareChangesWindow } from "./ChangesWindow";
import { COLLAPSE_ALL_KEY, EXPAND_ALL_KEY, FileTree, folderIds } from "./FileTree";
import { DetailRefLabels } from "./LogTable";
import { copyText, shortHash } from "./model";

export interface SelectedRow {
  row: LogRow;
  index: number;
}

interface Props {
  root: string;
  /** Selected rows, in Log order (newest first). */
  selection: SelectedRow[];
  dark: boolean;
  onShowCommit: (hash: string) => void;
}

/** The right side of the Log: the selected commit's files and details, or the diff between two commits. */
export function DetailsPane({ root, selection, dark, onShowCommit }: Props) {
  if (selection.length === 0) return <Message text="Select a commit to see its changes" />;
  if (selection.length === 2) return <Comparison root={root} newer={selection[0].row} older={selection[1].row} dark={dark} />;
  if (selection.length > 2) return <Message text={`${selection.length} commits selected`} />;
  return <CommitDetails root={root} hash={selection[0].row.commit.hash} dark={dark} onShowCommit={onShowCommit} />;
}

/** The pane's header row, level with the branch search and the Log filters. */
function Header({ children, tree }: { children?: React.ReactNode; tree?: TreeControl }) {
  return (
    <div className="toolbar lg-pane-header">
      <span className="lg-pane-title">{children}</span>
      {tree && (
        <>
          <span className="spacer" />
          <button className="icon-btn" title={`Expand All (${hotkeyLabel(EXPAND_ALL_KEY)})`} onClick={tree.expandAll}>
            <ExpandAll />
          </button>
          <button className="icon-btn" title={`Collapse All (${hotkeyLabel(COLLAPSE_ALL_KEY)})`} onClick={tree.collapseAll}>
            <CollapseAll />
          </button>
        </>
      )}
    </div>
  );
}

interface TreeControl {
  collapsed: Set<string>;
  setCollapsed: (c: Set<string>) => void;
  expandAll: () => void;
  collapseAll: () => void;
}

/** Collapsed folders of a file tree, with Expand All / Collapse All. */
function useTreeControl(files: CommitFileChange[] | null | undefined): TreeControl {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  return {
    collapsed,
    setCollapsed,
    expandAll: () => setCollapsed(new Set()),
    collapseAll: () => setCollapsed(new Set(folderIds(files ?? []))),
  };
}

function Message({ text, error }: { text: string; error?: boolean }) {
  return (
    <div className="lg-details">
      <Header />
      <div className={`lg-empty ${error ? "error-text" : "muted"}`}>{text}</div>
    </div>
  );
}

function fileMenu(root: string, f: CommitFileChange, open: () => void, e: React.MouseEvent) {
  showContextMenu(e, [
    { label: "Show Diff", onClick: open },
    hasAction("history.file") && { label: "Show History", onClick: () => runAction("history.file", root, f.path) },
    hasAction("file.open") && f.status !== Status.StatusDeleted && { label: "Open File", onClick: () => runAction("file.open", root, f.path) },
    { separator: true },
    { label: "Copy Path", onClick: () => copyText(f.path, "Path copied") },
  ]);
}

function CommitDetails({ root, hash, dark, onShowCommit }: { root: string; hash: string; dark: boolean; onShowCommit: (h: string) => void }) {
  const [d, setD] = useState<CommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [contained, setContained] = useState<{ branches: string[]; tags: string[] } | null>(null);
  const [containedErr, setContainedErr] = useState<string | null>(null);
  const tree = useTreeControl(d?.files);
  // A commit is shown: its files may be opened next, so have a changes window ready.
  useEffect(() => prepareChangesWindow(true), []);

  useEffect(() => {
    let stale = false;
    setError(null);
    setContained(null);
    setContainedErr(null);
    LogService.Details(root, hash)
      .then((v) => !stale && (setD(v), setSelected(null)))
      .catch((err) => !stale && setError(errorMessage(err)));
    // "Contained in" can take a while on big repositories: load it after the details, lazily.
    const t = window.setTimeout(() => {
      LogService.ContainedIn(root, hash)
        .then((c) => !stale && setContained({ branches: c?.branches ?? [], tags: c?.tags ?? [] }))
        .catch((err) => !stale && setContainedErr(errorMessage(err)));
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
  }, [root, hash]);

  if (error) return <Message text={error} error />;
  if (!d || d.hash !== hash) return <Message text="Loading…" />;
  const parent = d.parents?.[0] ?? "";
  const open = (f: CommitFileChange) =>
    openChanges({ root, title: `${shortHash(d.hash)} ${firstLineOf(d.message)}`, files: d.files ?? [], from: parent, to: d.hash, initial: f.path });
  const sameCommitter = d.committer === d.author && d.committerEmail === d.authorEmail;

  return (
    <div className="lg-details">
      <Header tree={tree}>
        {d.files?.length ?? 0} file{d.files?.length === 1 ? "" : "s"} changed
        {(d.parents?.length ?? 0) > 1 && <span className="muted"> · compared with the first parent</span>}
      </Header>
      <FilesInfoSplit
        files={<FileTree files={d.files ?? []} collapsed={tree.collapsed} onCollapsedChange={tree.setCollapsed} selected={selected} onSelect={(f) => setSelected(f.path)} onOpen={open} onContextMenu={(f, e) => fileMenu(root, f, () => open(f), e)} />}
        info={
          <>
            <pre className="lg-message">{d.message}</pre>
            <div className="lg-meta">
              <div>
                <button className="link lg-hash-link" title="Copy the full hash" onClick={() => copyText(d.hash, "Hash copied")}>
                  {d.hash}
                </button>
              </div>
              <div>
                <strong>{d.author}</strong> <span className="muted">&lt;{d.authorEmail}&gt;</span> <span className="muted">on {formatDate(d.authorTime)}</span>
              </div>
              {(!sameCommitter || d.commitTime !== d.authorTime) && (
                <div className="muted">
                  committed by {d.committer} &lt;{d.committerEmail}&gt; on {formatDate(d.commitTime)}
                </div>
              )}
              {(d.parents?.length ?? 0) > 0 && (
                <div className="muted">
                  {d.parents!.length > 1 ? "Parents " : "Parent "}
                  {d.parents!.map((p) => (
                    <button key={p} className="link lg-hash-link" onClick={() => onShowCommit(p)}>
                      {shortHash(p)}
                    </button>
                  ))}
                </div>
              )}
              {(d.refs?.length ?? 0) > 0 && (
                <div className="lg-meta-refs">
                  <DetailRefLabels refs={d.refs!} />
                </div>
              )}
              <div className="lg-contained">
                {containedErr ? (
                  <span className="error-text">{containedErr}</span>
                ) : !contained ? (
                  <span className="muted">Looking for branches containing this commit…</span>
                ) : (
                  <>
                    <span className="muted">In {contained.branches.length} branch{contained.branches.length === 1 ? "" : "es"}: </span>
                    {contained.branches.slice(0, 40).join(", ") || "none"}
                    {contained.branches.length > 40 && <span className="muted"> and {contained.branches.length - 40} more</span>}
                    {contained.tags.length > 0 && (
                      <div>
                        <span className="muted">Tags: </span>
                        {contained.tags.slice(0, 20).join(", ")}
                        {contained.tags.length > 20 && <span className="muted"> and {contained.tags.length - 20} more</span>}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        }
      />
    </div>
  );
}

function Comparison({ root, newer, older, dark }: { root: string; newer: LogRow; older: LogRow; dark: boolean }) {
  const [files, setFiles] = useState<CommitFileChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tree = useTreeControl(files);
  const [selected, setSelected] = useState<string | null>(null);
  const from = older.commit.hash;
  const to = newer.commit.hash;
  useEffect(() => {
    let stale = false;
    setFiles(null);
    setError(null);
    LogService.ChangedFiles(root, from, to)
      .then((f) => !stale && setFiles(f ?? []))
      .catch((err) => !stale && setError(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, from, to]);
  const title = `Changes between ${shortHash(from)} and ${shortHash(to)}`;
  const open = (f: CommitFileChange) => files && openChanges({ root, title, files, from, to, initial: f.path });
  return (
    <div className="lg-details">
      <Header tree={files ? tree : undefined}>
        {title}
        {files && <span className="muted"> · {files.length} files</span>}
      </Header>
      <FilesInfoSplit
        files={
          error ? (
            <div className="lg-empty error-text">{error}</div>
          ) : files ? (
            <FileTree files={files} collapsed={tree.collapsed} onCollapsedChange={tree.setCollapsed} selected={selected} onSelect={(f) => setSelected(f.path)} onOpen={open} onContextMenu={(f, e) => fileMenu(root, f, () => open(f), e)} />
          ) : (
            <div className="lg-empty muted">Loading…</div>
          )
        }
        info={
          <div className="lg-meta">
            <div>
              <span className="lg-hash-text">{shortHash(older.commit.hash)}</span> {older.commit.subject}
            </div>
            <div className="muted">→</div>
            <div>
              <span className="lg-hash-text">{shortHash(newer.commit.hash)}</span> {newer.commit.subject}
            </div>
          </div>
        }
      />
    </div>
  );
}

/** Opens a commit's changes (against its first parent), as double-clicking one of its files does. */
export async function openCommitChanges(root: string, hash: string) {
  try {
    const d = await LogService.Details(root, hash);
    if (!d) return;
    if (!d.files?.length) {
      notify({ kind: "info", title: "No changes", message: `${shortHash(d.hash)} changes no files compared with its first parent.` });
      return;
    }
    openChanges({ root, title: `${shortHash(d.hash)} ${firstLineOf(d.message)}`, files: d.files, from: d.parents?.[0] ?? "", to: d.hash });
  } catch (err) {
    notifyError("Could not show the changes", err);
  }
}

const SPLIT_KEY = "qc.log.detailsFilesShare";

/**
 * The files above the commit details, with a splitter between them to drag
 * up and down. The files' share of the height is remembered.
 */
function FilesInfoSplit({ files, info }: { files: React.ReactNode; info: React.ReactNode }) {
  const [share, setShare] = usePersistentState(SPLIT_KEY, 0.5);
  const box = useRef<HTMLDivElement>(null);
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = box.current;
    if (!el) return;
    const move = (ev: MouseEvent) => {
      const r = el.getBoundingClientRect();
      if (r.height <= 0) return;
      // Each side keeps at least 60px (log.css min-height), and 10% of the pane.
      const min = Math.max(0.1, 60 / r.height);
      setShare(Math.max(min, Math.min(1 - min, (ev.clientY - r.top) / r.height)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-v");
    };
    document.body.classList.add("resizing-v");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return (
    <div className="lg-details-split" ref={box}>
      <div className="lg-details-files" style={{ flexGrow: share }}>
        {files}
      </div>
      <div className="splitter-h" onMouseDown={startResize} onDoubleClick={() => setShare(0.5)} />
      <div className="lg-details-info selectable" style={{ flexGrow: 1 - share }}>
        {info}
      </div>
    </div>
  );
}

function firstLineOf(s: string) {
  const i = s.indexOf("\n");
  return i < 0 ? s : s.slice(0, i);
}
