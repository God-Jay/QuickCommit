/**
 * Comparison dialogs and small commands shared by the Project tool window,
 * the file viewer and the History tool window.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Clipboard } from "@wailsio/runtime";
import { FilesService, GitService, HistoryService } from "../../../bindings/quickcommit";
import { Status, type PathChange, type PathRevision, type RefChoice } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { RevisionDiff, WORKTREE } from "../RevisionDiff";
import { ContentDiff } from "../changes/dialogs";
import { baseName, formatDate } from "../../format";
import { errorMessage, isMac, usePersistentState, usePrefersDark } from "../../util";
import { listKeyNav, VirtualList, type VirtualListHandle } from "./VirtualList";
import { SwapIcon } from "./icons";
import "./files.css";

// ---- small commands -------------------------------------------------------

export async function copyText(text: string, what = "Copied") {
  try {
    await Clipboard.SetText(text);
  } catch {
    await navigator.clipboard?.writeText(text);
  }
  notify({ kind: "info", title: what, message: text });
}

export function joinPath(root: string, path: string): string {
  return path ? `${root.replace(/\/$/, "")}/${path}` : root;
}

export const revealLabel = isMac ? "Reveal in Finder" : navigator.platform.toLowerCase().startsWith("win") ? "Show in Explorer" : "Open Containing Folder";

export function reveal(root: string, path: string) {
  FilesService.Reveal(root, path).catch((err) => notifyError(revealLabel, err));
}

export const terminalLabel = "Open in Terminal";

/** A new tab in the Terminal tool window, in path's folder (path itself for a folder; "" is the project root). */
export function openInTerminal(root: string, path = "") {
  runAction("terminal.open", root, path);
}

/** A short label for a revision: 8 characters of a hash, else the name. */
export function revLabel(rev: string): string {
  if (rev === WORKTREE) return "Local";
  if (rev === "") return "(none)";
  return /^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 8) : rev;
}

function useDark() {
  return usePrefersDark();
}

// ---- revision diff dialog (diff.revisions) --------------------------------

export interface RevisionPair {
  path: string;
  oldPath?: string;
  from: string;
  to: string;
}

/** Opens a diff of one file between two revisions in a large dialog. */
export function openRevisionDiffDialog(root: string, p: RevisionPair, title?: string) {
  if (!p?.path) return;
  openDialog((close) => <RevisionDiffDialog root={root} p={p} title={title} onClose={() => close()} />);
}

function RevisionDiffDialog({ root, p, title, onClose }: { root: string; p: RevisionPair; title?: string; onClose: () => void }) {
  const dark = useDark();
  const [sideBySide, setSideBySide] = usePersistentState("qc.hf.sideBySide", true);
  const left = `${revLabel(p.from)}${p.oldPath && p.oldPath !== p.path ? ` (${p.oldPath})` : ""}`;
  return (
    <Dialog title={title ?? `${baseName(p.path)}: ${revLabel(p.from)} → ${revLabel(p.to)}`} onClose={onClose} large>
      <div className="hf-diff-dialog">
        <div className="toolbar">
          <span className="hf-diff-sides">
            <span className="hf-rev">{left}</span>
            <span className="muted">→</span>
            <span className="hf-rev">{revLabel(p.to)}</span>
            <span className="muted hf-diff-path" title={p.path}>
              {p.path}
            </span>
          </span>
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={sideBySide} onChange={(e) => setSideBySide(e.target.checked)} /> Side by side
          </label>
        </div>
        <RevisionDiff root={root} path={p.path} oldPath={p.oldPath} from={p.from} to={p.to} dark={dark} sideBySide={sideBySide} />
      </div>
    </Dialog>
  );
}

// ---- a list of changed files with a diff ----------------------------------

/** Files on the left, the selected file's diff from → to on the right. */
export function FileListDiff({ root, files, from, to, dark, empty = "No differences" }: { root: string; files: PathChange[]; from: string; to: string; dark: boolean; empty?: string }) {
  const [sel, setSel] = useState(0);
  const listRef = useRef<VirtualListHandle>(null);
  useEffect(() => setSel(0), [files]);
  const cur = files[Math.min(sel, files.length - 1)];
  if (files.length === 0) return <div className="empty hf-empty">{empty}</div>;
  return (
    <div className="hf-split">
      <VirtualList
        ref={listRef}
        className="hf-filelist"
        count={files.length}
        rowHeight={22}
        role="listbox"
        ariaLabel="Changed files"
        onKeyDown={(e) => {
          const n = listKeyNav(e, sel, files.length);
          if (n !== null) {
            setSel(n);
            listRef.current?.scrollToIndex(n);
          }
        }}
        renderRow={(i, style) => {
          const f = files[i];
          const slash = f.path.lastIndexOf("/");
          return (
            <div key={f.path} style={style} className={`hf-row ${i === sel ? "selected" : ""}`} onMouseDown={() => setSel(i)} title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
              <span className={`hf-name st-${f.status}`}>{f.path.slice(slash + 1)}</span>
              <span className="hf-dir muted">{slash > 0 ? f.path.slice(0, slash) : ""}</span>
            </div>
          );
        }}
      />
      <div className="hf-split-main">
        {cur && <RevisionDiff root={root} path={cur.path} oldPath={cur.oldPath || undefined} from={cur.status === Status.StatusAdded ? "" : from} to={cur.status === Status.StatusDeleted ? "" : to} dark={dark} />}
      </div>
    </div>
  );
}

export function openFileListDiffDialog(root: string, title: string, files: PathChange[], from: string, to: string) {
  openDialog((close) => <FileListDiffDialog root={root} title={title} files={files} from={from} to={to} onClose={() => close()} />);
}

function FileListDiffDialog({ root, title, files, from, to, onClose }: { root: string; title: string; files: PathChange[]; from: string; to: string; onClose: () => void }) {
  const dark = useDark();
  return (
    <Dialog title={title} onClose={onClose} large>
      <div className="hf-diff-dialog">
        <div className="toolbar">
          <span className="muted">
            {files.length} {files.length === 1 ? "file" : "files"} · {revLabel(from)} → {revLabel(to)}
          </span>
        </div>
        <FileListDiff root={root} files={files} from={from} to={to} dark={dark} />
      </div>
    </Dialog>
  );
}

// ---- pick a branch or tag -------------------------------------------------

/** Asks for a branch or tag. Resolves its name, or undefined when cancelled. */
export function pickRef(root: string, title: string): Promise<string | undefined> {
  return openDialog<string>((close) => <RefPicker root={root} title={title} onDone={close} />);
}

const KIND_LABEL: Record<string, string> = { branch: "Local", remote: "Remote", tag: "Tags" };

function RefPicker({ root, title, onDone }: { root: string; title: string; onDone: (v?: string) => void }) {
  const [refs, setRefs] = useState<RefChoice[] | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const listRef = useRef<VirtualListHandle>(null);
  useEffect(() => {
    FilesService.Refs(root)
      .then((r) => setRefs(r ?? []))
      .catch((err) => {
        notifyError("Could not list branches", err);
        setRefs([]);
      });
  }, [root]);
  const shown = useMemo(() => {
    const lq = q.trim().toLowerCase();
    return (refs ?? []).filter((r) => !lq || r.name.toLowerCase().includes(lq));
  }, [refs, q]);
  useEffect(() => setSel(0), [q]);
  return (
    <Dialog
      title={title}
      onClose={() => onDone(undefined)}
      width={460}
      footer={
        <>
          <button onClick={() => onDone(undefined)}>Cancel</button>
          <button className="primary" disabled={!shown[sel]} onClick={() => onDone(shown[sel]?.name)}>
            Compare
          </button>
        </>
      }
    >
      <input
        className="input"
        placeholder="Filter branches and tags"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && shown[sel]) {
            e.preventDefault();
            onDone(shown[sel].name);
            return;
          }
          if (e.key === "Home" || e.key === "End") return;
          const n = listKeyNav(e, sel, shown.length);
          if (n !== null) {
            setSel(n);
            listRef.current?.scrollToIndex(n);
          }
        }}
      />
      <div className="hf-picker">
        {refs === null ? (
          <div className="muted small">Loading…</div>
        ) : shown.length === 0 ? (
          <div className="muted small">No matching branches or tags</div>
        ) : (
          <VirtualList
            ref={listRef}
            tabIndex={-1}
            count={shown.length}
            rowHeight={24}
            renderRow={(i, style) => {
              const r = shown[i];
              return (
                <div key={`${r.kind}:${r.name}`} style={style} className={`hf-row ${i === sel ? "selected" : ""}`} onMouseDown={() => setSel(i)} onDoubleClick={() => onDone(r.name)}>
                  <span className={`hf-name ${r.current ? "hf-current" : ""}`}>{r.name}</span>
                  <span className="hf-dir muted">{KIND_LABEL[r.kind] ?? r.kind}</span>
                </div>
              );
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

// ---- pick a revision of a file --------------------------------------------

export interface PickedRevision {
  rev: string;
  /** The file's path at that revision (it may have been renamed since). */
  path: string;
}

/** Asks for a revision of path: one of its commits, or any typed revision. */
export function pickRevision(root: string, path: string): Promise<PickedRevision | undefined> {
  return openDialog<PickedRevision>((close) => <RevisionPicker root={root} path={path} onDone={close} />);
}

function RevisionPicker({ root, path, onDone }: { root: string; path: string; onDone: (v?: PickedRevision) => void }) {
  const [revs, setRevs] = useState<PathRevision[] | null>(null);
  const [typed, setTyped] = useState("");
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<VirtualListHandle>(null);
  useEffect(() => {
    HistoryService.FileHistory(root, path, 0, 300)
      .then((h) => setRevs(h?.revisions ?? []))
      .catch(() => setRevs([]));
  }, [root, path]);

  const submit = async () => {
    const t = typed.trim();
    if (t) {
      try {
        const hash = await FilesService.ResolveRevision(root, t);
        onDone({ rev: hash, path });
      } catch (err) {
        setError(errorMessage(err));
      }
      return;
    }
    const r = revs?.[sel];
    if (r) onDone({ rev: r.hash, path: r.path || path });
  };

  return (
    <Dialog
      title={`Compare ${baseName(path)} with Revision`}
      onClose={() => onDone(undefined)}
      width={640}
      footer={
        <>
          <button onClick={() => onDone(undefined)}>Cancel</button>
          <button className="primary" disabled={!typed.trim() && !revs?.[sel]} onClick={submit}>
            Compare
          </button>
        </>
      }
    >
      <label className="field">
        <span>Revision (hash, tag, HEAD~2…) — or pick a commit below</span>
        <input
          className="input"
          value={typed}
          placeholder="Leave empty to use the selected commit"
          onChange={(e) => {
            setTyped(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
              return;
            }
            if (typed || e.key === "Home" || e.key === "End") return;
            const n = listKeyNav(e, sel, revs?.length ?? 0);
            if (n !== null) {
              setSel(n);
              listRef.current?.scrollToIndex(n);
            }
          }}
        />
      </label>
      {error && <p className="error-text small">{error}</p>}
      <div className="hf-picker tall">
        {revs === null ? (
          <div className="muted small">Loading…</div>
        ) : revs.length === 0 ? (
          <div className="muted small">No commits for this file</div>
        ) : (
          <VirtualList
            ref={listRef}
            tabIndex={-1}
            count={revs.length}
            rowHeight={24}
            renderRow={(i, style) => {
              const r = revs[i];
              return (
                <div
                  key={r.hash}
                  style={style}
                  className={`hf-row hf-commit-row ${i === sel && !typed ? "selected" : ""}`}
                  onMouseDown={() => {
                    setSel(i);
                    setTyped("");
                  }}
                  onDoubleClick={() => onDone({ rev: r.hash, path: r.path || path })}
                >
                  <span className="hf-hash">{r.hash.slice(0, 8)}</span>
                  <span className="hf-subject" title={r.subject}>
                    {r.subject}
                  </span>
                  <span className="muted hf-author">{r.author}</span>
                  <span className="muted hf-date">{formatDate(r.time)}</span>
                </div>
              );
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

// ---- compare commands -----------------------------------------------------

/** Compare with Branch…: a file's diff, or a directory's changed files, from the ref to the working tree. */
export async function compareWithBranch(root: string, path: string, isDir: boolean) {
  const ref = await pickRef(root, `Compare ${path ? baseName(path) : "Project"} with Branch`);
  if (!ref) return;
  if (!isDir) {
    openRevisionDiffDialog(root, { path, from: ref, to: WORKTREE });
    return;
  }
  try {
    const files = (await FilesService.ChangedFiles(root, ref, WORKTREE, path)) ?? [];
    openFileListDiffDialog(root, `${path || "Project"}: ${ref} → Local`, files, ref, WORKTREE);
  } catch (err) {
    notifyError("Compare with Branch failed", err);
  }
}

/** Compare with Revision…: pick a commit of the file, then diff it with the working tree. */
export async function compareWithRevision(root: string, path: string) {
  const picked = await pickRevision(root, path);
  if (!picked) return;
  openRevisionDiffDialog(root, { path, oldPath: picked.path !== path ? picked.path : undefined, from: picked.rev, to: WORKTREE });
}

async function clipboardText(): Promise<string> {
  try {
    return await Clipboard.Text();
  } catch {
    return (await navigator.clipboard?.readText().catch(() => "")) ?? "";
  }
}
/** Compare with Clipboard: the file on disk on the left, the clipboard's text on the right. */
export async function compareWithClipboard(root: string, path: string) {
  let file;
  try {
    file = await GitService.FileAt(root, WORKTREE, path);
  } catch (err) {
    notifyError("Compare with Clipboard failed", err);
    return;
  }
  const problem = !file || file.missing ? `${path} is not on disk` : file.binary ? `${path} is a binary file` : file.tooLarge ? `${path} is too large to compare` : "";
  if (problem || !file) {
    notify({ kind: "error", title: "Compare with Clipboard", message: problem });
    return;
  }
  await compareTextWithClipboard(path, file.content ?? "", "Local");
}
/** Compares text (an editor's content or selection, labelled `side`) with the clipboard. */
export async function compareTextWithClipboard(path: string, text: string, side: string) {
  const clip = await clipboardText();
  if (!clip) {
    notify({ kind: "info", title: "Compare with Clipboard", message: "The clipboard has no text" });
    return;
  }
  openDialog((close) => <ClipboardDiffDialog path={path} content={text} side={side} clip={clip} onClose={() => close()} />);
}
function ClipboardDiffDialog({ path, content, side, clip, onClose }: { path: string; content: string; side: string; clip: string; onClose: () => void }) {
  const dark = useDark();
  return (
    <Dialog title={`${baseName(path)} vs Clipboard`} onClose={onClose} large>
      <div className="hf-diff-dialog">
        <div className="toolbar">
          <span className="hf-diff-sides">
            <span className="hf-rev">{side}</span>
            <span className="muted">→</span>
            <span className="hf-rev">Clipboard</span>
            <span className="muted hf-diff-path" title={path}>
              {path}
            </span>
          </span>
        </div>
        <ContentDiff path={path} original={content} modified={clip} dark={dark} />
      </div>
    </Dialog>
  );
}
// ---- Compare Branches dialog ---------------------------------------------

export function openCompareBranches(root: string, a?: string, b?: string) {
  openDialog((close) => <CompareBranchesDialog root={root} initialA={a} initialB={b} onClose={() => close()} />);
}

function CompareBranchesDialog({ root, initialA, initialB, onClose }: { root: string; initialA?: string; initialB?: string; onClose: () => void }) {
  const dark = useDark();
  const [refs, setRefs] = useState<RefChoice[]>([]);
  const [a, setA] = useState(initialA ?? "");
  const [b, setB] = useState(initialB ?? "");
  const [threeDot, setThreeDot] = usePersistentState("qc.hf.compareThreeDot", true);
  const [result, setResult] = useState<{ base: string; files: PathChange[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    FilesService.Refs(root)
      .then((list) => {
        const r = list ?? [];
        setRefs(r);
        const current = r.find((x) => x.current)?.name ?? "HEAD";
        setA((v) => v || current);
        setB((v) => v || r.find((x) => x.kind === "branch" && !x.current)?.name || r.find((x) => x.name !== current)?.name || "");
      })
      .catch((err) => setError(errorMessage(err)));
  }, [root]);

  useEffect(() => {
    if (!a.trim() || !b.trim()) return;
    let stale = false;
    setBusy(true);
    const t = setTimeout(() => {
      FilesService.CompareRefs(root, a.trim(), b.trim(), threeDot)
        .then((res) => {
          if (stale || !res) return;
          setResult({ base: res.base, files: res.files ?? [] });
          setError(null);
        })
        .catch((err) => {
          if (stale) return;
          setResult(null);
          setError(errorMessage(err));
        })
        .finally(() => !stale && setBusy(false));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [root, a, b, threeDot]);

  return (
    <Dialog title="Compare Branches" onClose={onClose} large>
      <div className="hf-diff-dialog">
        <div className="toolbar hf-compare-bar">
          <datalist id="hf-refs">
            {refs.map((r) => (
              <option key={`${r.kind}:${r.name}`} value={r.name} />
            ))}
          </datalist>
          <input className="input hf-ref-input" list="hf-refs" value={a} onChange={(e) => setA(e.target.value)} aria-label="Base branch" />
          <button
            className="icon-btn"
            title="Swap"
            onClick={() => {
              setA(b);
              setB(a);
            }}
          >
            <SwapIcon />
          </button>
          <input className="input hf-ref-input" list="hf-refs" value={b} onChange={(e) => setB(e.target.value)} aria-label="Compared branch" />
          <label className="toggle" title={`On: what ${b || "B"} changed since it forked from ${a || "A"} (A...B). Off: every difference between them (A..B).`}>
            <input type="checkbox" checked={threeDot} onChange={(e) => setThreeDot(e.target.checked)} /> Since common ancestor
          </label>
          <span className="spacer" />
          <span className="muted small">{busy ? "Comparing…" : result ? `${result.files.length} ${result.files.length === 1 ? "file" : "files"}` : ""}</span>
        </div>
        {error ? (
          <div className="empty error-text hf-empty">{error}</div>
        ) : result ? (
          <FileListDiff root={root} files={result.files} from={result.base} to={b.trim()} dark={dark} empty="The branches have the same files" />
        ) : (
          <div className="empty hf-empty muted">Pick two branches</div>
        )}
      </div>
    </Dialog>
  );
}

// ---- commit details (fallback when the Log doesn't provide commit.details) --

/** Shows a commit: the Log's details when available, else its files and diffs here. */
export function showCommit(root: string, hash: string, subject?: string) {
  if (hasAction("commit.details")) {
    runAction("commit.details", root, hash);
    return;
  }
  openDialog((close) => <CommitFilesDialog root={root} hash={hash} subject={subject} onClose={() => close()} />);
}

function CommitFilesDialog({ root, hash, subject, onClose }: { root: string; hash: string; subject?: string; onClose: () => void }) {
  const dark = useDark();
  const [files, setFiles] = useState<PathChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    HistoryService.CommitChanges(root, hash, "")
      .then((f) => setFiles(f ?? []))
      .catch((err) => setError(errorMessage(err)));
  }, [root, hash]);
  return (
    <Dialog title={`Commit ${hash.slice(0, 8)}${subject ? `: ${subject}` : ""}`} onClose={onClose} large>
      <div className="hf-diff-dialog">
        <div className="toolbar">
          <span className="hf-hash">{hash}</span>
          <span className="spacer" />
          <button className="small-btn" onClick={() => copyText(hash, "Revision copied")}>
            Copy Revision Number
          </button>
        </div>
        {error ? (
          <div className="empty error-text hf-empty">{error}</div>
        ) : files === null ? (
          <div className="empty hf-empty muted">Loading…</div>
        ) : (
          <FileListDiff root={root} files={files} from={`${hash}^`} to={hash} dark={dark} empty="The commit changes no files" />
        )}
      </div>
    </Dialog>
  );
}
