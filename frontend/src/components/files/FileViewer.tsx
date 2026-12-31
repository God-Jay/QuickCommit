import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FilesService, GitService, HistoryService } from "../../../bindings/quickcommit";
import type { Blame, BlameChunk, BlameCommit, FileContent, GutterChange } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { useRepoChanged } from "../../api";
import { matchHotkey, useHotkey } from "../../hotkeys";
import { languageFor, monaco } from "../../monaco";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { WORKTREE } from "../RevisionDiff";
import { showHistory, showLineHistory } from "../history/store";
import {
  compareWithBranch,
  compareTextWithClipboard,
  compareWithRevision,
  copyText,
  joinPath,
  openInTerminal,
  openRevisionDiffDialog,
  reveal,
  revealLabel,
  revLabel,
  showCommit,
  terminalLabel,
} from "./dialogs";
import { MarkdownPreview } from "./MarkdownPreview";
import { ScrollSync } from "./markdownSync";
import { ImageView } from "./MediaViewer";
import { mediaUrl } from "./media";
import { hasPreview, isMarkdown, openViewerTab, setAnnotate, viewerSelection, viewMode, type ViewerTab } from "./store";

interface Props {
  root: string;
  tab: ViewerTab;
  dark: boolean;
  /** Visible and in the active project tab: shortcuts apply. */
  active: boolean;
  reveal: { line: number; nonce: number } | null;
}

/** Scroll positions of closed-and-reopened (or switched-away) viewers. */
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState>();

/** App shortcuts that must reach the window even when the viewer has focus. */
const FORWARDED_KEYS = [
  "mod+e",
  "mod+shift+o",
  "mod+shift+f",
  "mod+k",
  "mod+shift+k",
  "alt+mod+k",
  "mod+t",
  "alt+mod+z",
  "ctrl+v",
  "mod+d",
  "mod+r",
  "f7",
  "shift+f7",
  ...Array.from({ length: 10 }, (_, i) => `mod+${i}`),
];

const MARKER_COLORS: Record<string, string> = { added: "#5fb865", modified: "#6f9fe8", deleted: "#9aa0a6" };

/**
 * The read-only file viewer: Monaco with syntax highlighting, change markers
 * against HEAD in the gutter (click one for the old text and Rollback), and
 * optional annotations (blame) in a gutter of its own. Markdown and SVG files
 * can show their rendered preview instead of the text, or beside it.
 */
export function FileViewer({ root, tab, dark, active, reveal: revealReq }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const markers = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const flash = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const [content, setContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changes, setChanges] = useState<GutterChange[]>([]);
  const changesRef = useRef<GutterChange[]>([]);
  changesRef.current = changes;
  const [blame, setBlame] = useState<Blame | null>(null);
  const [popup, setPopup] = useState<{ change: GutterChange; x: number; y: number } | null>(null);
  const [tick, setTick] = useState(0);
  const loaded = useRef(false);
  const rev = tab.rev || WORKTREE;
  const isWorktree = rev === WORKTREE;
  const stateKey = `${root}\n${tab.key}`;
  const markdown = isMarkdown(tab.path);
  const view = hasPreview(tab.path) ? viewMode(tab) : "text";
  const previewEl = useRef<HTMLDivElement>(null);

  // ---- editor ------------------------------------------------------------

  useLayoutEffect(() => {
    if (!host.current) return;
    const model = monaco.editor.createModel("", languageFor(tab.path));
    const e = monaco.editor.create(host.current, {
      model,
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      contextmenu: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      wordWrap: markdown ? "on" : "off",
      lineDecorationsWidth: 12,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
      renderLineHighlight: "line",
      occurrencesHighlight: "off",
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
    });
    editorRef.current = e;
    const getSel = () => {
      const ds = window.getSelection();
      if (ds && !ds.isCollapsed && previewEl.current?.contains(ds.anchorNode)) return ds.toString();
      const sel = e.getSelection();
      return sel && !sel.isEmpty() ? (e.getModel()?.getValueInRange(sel) ?? "") : "";
    };
    viewerSelection.set(root, getSel);
    // Monaco binds some app shortcuts itself (⌘E is "find with selection", ⌘K
    // starts a chord) and stops them there. Catch those before it does and
    // hand them to the window, where the app's useHotkey listeners are.
    const hostEl = host.current;
    const onKeyCapture = (ev: KeyboardEvent) => {
      if (!FORWARDED_KEYS.some((k) => matchHotkey(k, ev))) return;
      ev.preventDefault();
      ev.stopPropagation();
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: ev.key, code: ev.code, metaKey: ev.metaKey, ctrlKey: ev.ctrlKey, altKey: ev.altKey, shiftKey: ev.shiftKey, bubbles: true, cancelable: true }),
      );
    };
    hostEl.addEventListener("keydown", onKeyCapture, true);
    markers.current = e.createDecorationsCollection();
    flash.current = e.createDecorationsCollection();
    const bump = () => setTick((t) => t + 1);
    const subs = [e.onDidScrollChange(bump), e.onDidLayoutChange(bump), e.onDidChangeHiddenAreas(bump), e.onDidContentSizeChange(bump)];
    return () => {
      const vs = e.saveViewState();
      if (vs && loaded.current) viewStates.set(stateKey, vs);
      if (viewerSelection.get(root) === getSel) viewerSelection.delete(root);
      hostEl.removeEventListener("keydown", onKeyCapture, true);
      subs.forEach((s) => s.dispose());
      e.dispose();
      model.dispose();
      editorRef.current = null;
    };
    // The viewer is keyed by tab, so path and revision never change here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  // ---- content, markers, annotations ------------------------------------

  const loadContent = useCallback(async () => {
    try {
      const fc = await GitService.FileAt(root, rev, tab.path);
      const e = editorRef.current;
      if (!fc || !e) return;
      setContent(fc);
      setError(null);
      const text = fc.missing || fc.binary || fc.tooLarge ? "" : fc.content;
      const model = e.getModel();
      if (model && model.getValue() !== text) {
        const vs = loaded.current ? e.saveViewState() : viewStates.get(stateKey);
        model.setValue(text);
        if (vs) e.restoreViewState(vs);
      }
      loaded.current = true;
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root, rev, tab.path, stateKey]);

  const loadChanges = useCallback(async () => {
    if (!isWorktree) return;
    try {
      setChanges((await FilesService.LineChanges(root, tab.path)) ?? []);
    } catch {
      setChanges([]);
    }
  }, [root, tab.path, isWorktree]);

  const loadBlame = useCallback(async () => {
    if (!tab.annotate) {
      setBlame(null);
      return;
    }
    try {
      setBlame(await HistoryService.Blame(root, rev, tab.path));
    } catch (err) {
      notifyError("Annotate failed", err);
      setAnnotate(root, tab.key, false);
    }
  }, [root, rev, tab.path, tab.key, tab.annotate]);

  useEffect(() => {
    loadContent();
    loadChanges();
  }, [loadContent, loadChanges]);
  useEffect(() => {
    loadBlame();
  }, [loadBlame]);
  useRepoChanged(root, () => {
    if (!isWorktree) return;
    loadContent();
    loadChanges();
    if (tab.annotate) loadBlame();
  });

  // Change markers as line decorations.
  useEffect(() => {
    const lines = editorRef.current?.getModel()?.getLineCount() ?? 1;
    markers.current?.set(
      changes.map((c) => {
        const deleted = c.kind === "deleted";
        const start = Math.min(lines, Math.max(1, c.newStart));
        const end = deleted ? start : Math.min(lines, c.newStart + c.newLines - 1);
        return {
          range: new monaco.Range(start, 1, end, 1),
          options: {
            isWholeLine: true,
            linesDecorationsClassName: `hf-gutter hf-gutter-${c.kind}${deleted && c.newStart === 0 ? " top" : ""}`,
            overviewRuler: { color: MARKER_COLORS[c.kind], position: monaco.editor.OverviewRulerLane.Left },
          },
        };
      }),
    );
  }, [changes, content]);

  // Click a marker: the old text and Rollback.
  useEffect(() => {
    const e = editorRef.current;
    if (!e) return;
    const sub = e.onMouseDown((ev) => {
      if (ev.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) return;
      const line = ev.target.position?.lineNumber;
      if (!line) return;
      const c = changeAtLine(changesRef.current, line);
      if (c) setPopup({ change: c, x: ev.event.browserEvent.clientX, y: ev.event.browserEvent.clientY });
    });
    return () => sub.dispose();
  }, []);

  // ---- reveal a line -------------------------------------------------------

  const revealed = useRef(0);
  useEffect(() => {
    const e = editorRef.current;
    if (!e || !revealReq || !content || view === "preview" || revealed.current === revealReq.nonce) return;
    revealed.current = revealReq.nonce;
    if (sync.current) sync.current.driver = "editor"; // the preview follows the revealed line
    const line = Math.max(1, Math.min(revealReq.line, e.getModel()?.getLineCount() ?? 1));
    e.revealLineInCenter(line);
    e.setPosition({ lineNumber: line, column: 1 });
    flash.current?.set([{ range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: "hf-line-flash" } }]);
    const t = setTimeout(() => flash.current?.clear(), 1500);
    e.focus();
    return () => clearTimeout(t);
  }, [revealReq?.nonce, content, view]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- shortcuts: F7 / ⇧F7 between changes ---------------------------------

  const jump = (dir: 1 | -1) => {
    const e = editorRef.current;
    if (!e || changes.length === 0) return;
    const cur = e.getPosition()?.lineNumber ?? 1;
    const starts = changes.map((c) => Math.max(1, c.newStart));
    const target = dir > 0 ? (starts.find((s) => s > cur) ?? starts[0]) : ([...starts].reverse().find((s) => s < cur) ?? starts[starts.length - 1]);
    e.revealLineInCenter(target);
    e.setPosition({ lineNumber: target, column: 1 });
  };
  useHotkey("f7", () => jump(1), active && changes.length > 0);
  useHotkey("shift+f7", () => jump(-1), active && changes.length > 0);

  // ---- context menu --------------------------------------------------------

  useEffect(() => {
    const e = editorRef.current;
    if (!e) return;
    const sub = e.onContextMenu((ev) => {
      const sel = e.getSelection();
      const hasSel = !!sel && !sel.isEmpty();
      let start = sel?.startLineNumber ?? ev.target.position?.lineNumber ?? 1;
      let end = sel?.endLineNumber ?? start;
      if (hasSel && sel && sel.endColumn === 1 && end > start) end--;
      if (!hasSel && ev.target.position) start = end = ev.target.position.lineNumber;
      const items: (MenuItem | false)[] = [
        hasSel && { label: "Copy", shortcut: "⌘C", onClick: () => copyText(e.getModel()?.getValueInRange(sel!) ?? "", "Copied") },
        hasSel && { separator: true },
        { label: tab.annotate ? "Close Annotations" : "Annotate", onClick: () => setAnnotate(root, tab.key, !tab.annotate) },
        { label: "Show History", onClick: () => showHistory(root, tab.path) },
        isWorktree && { label: start === end ? "Show History for Line" : "Show History for Selection", onClick: () => showLineHistory(root, tab.path, start, end) },
        isWorktree && changesRef.current.length > 0 && { label: "Show Diff with HEAD", onClick: () => openRevisionDiffDialog(root, { path: tab.path, from: "HEAD", to: WORKTREE }) },
        { separator: true },
        !isWorktree && { label: "Compare with Local", onClick: () => openRevisionDiffDialog(root, { path: tab.path, from: rev, to: WORKTREE }) },
        { label: "Compare with Branch…", onClick: () => compareWithBranch(root, tab.path, false) },
        { label: "Compare with Revision…", onClick: () => compareWithRevision(root, tab.path) },
        {
          // As in GoLand: the selection when there is one, else what the viewer shows.
          label: hasSel ? "Compare Selection with Clipboard" : "Compare with Clipboard",
          onClick: () => {
            const model = e.getModel();
            if (!model) return;
            const text = hasSel ? model.getValueInRange(sel!) : model.getValue();
            compareTextWithClipboard(tab.path, text, hasSel ? "Selection" : isWorktree ? "Local" : revLabel(rev));
          },
        },
        { separator: true },
        { label: "Copy Path", onClick: () => copyText(joinPath(root, tab.path), "Path copied") },
        { label: "Copy Relative Path", onClick: () => copyText(tab.path, "Path copied") },
        isWorktree && { label: revealLabel, onClick: () => reveal(root, tab.path) },
        isWorktree && { label: terminalLabel, onClick: () => openInTerminal(root, tab.path) },
      ];
      showContextMenu(ev.event.browserEvent, items);
    });
    return () => sub.dispose();
  }, [root, tab.key, tab.path, tab.annotate, isWorktree, rev]);

  const note = error
    ? error
    : !content
      ? "Loading…"
      : content.missing
        ? isWorktree
          ? "The file was deleted"
          : `The file does not exist at ${revLabel(rev)}`
        : content.binary
          ? "Binary file — no text preview"
          : content.tooLarge
            ? "File is too large to show"
            : null;

  // ---- preview: Markdown, SVG -------------------------------------------------

  const showPreview = view !== "text" && !note && !!content;
  const split = showPreview && view === "split";
  const [ratio, setRatio] = usePersistentState("qc.hf.markdownSplit", 0.5);
  const sync = useRef<ScrollSync | null>(null);

  useEffect(() => {
    const e = editorRef.current;
    const p = previewEl.current;
    // Scroll sync needs source lines in the preview: Markdown only.
    if (!showPreview || !markdown || !e || !p) return;
    const s = new ScrollSync(e, p);
    sync.current = s;
    // Only the preview shows: it drives, so the text is at the same place when shown again.
    s.driver = view === "preview" ? "preview" : "editor";
    const toEditor = () => view === "split" && (s.driver = "editor");
    const toPreview = () => (s.driver = "preview");
    const hostEl = host.current;
    const opts = { capture: true, passive: true };
    for (const ev of ["wheel", "pointerdown", "keydown"]) {
      hostEl?.addEventListener(ev, toEditor, opts);
      p.addEventListener(ev, toPreview, opts);
    }
    const onEditorScroll = e.onDidScrollChange(() => s.driver === "editor" && s.fromEditor());
    const onPreviewScroll = () => s.driver === "preview" && s.fromPreview();
    p.addEventListener("scroll", onPreviewScroll, { passive: true });
    // Images loading, <details> opening, the panes resizing: blocks move.
    const ro = new ResizeObserver(() => {
      s.invalidate();
      s.follow();
    });
    ro.observe(p);
    if (p.firstElementChild) ro.observe(p.firstElementChild);
    s.follow();
    return () => {
      for (const ev of ["wheel", "pointerdown", "keydown"]) {
        hostEl?.removeEventListener(ev, toEditor, opts);
        p.removeEventListener(ev, toPreview, opts);
      }
      onEditorScroll.dispose();
      p.removeEventListener("scroll", onPreviewScroll);
      ro.disconnect();
      sync.current = null;
    };
  }, [showPreview, markdown, view]);

  const startSplitResize = (ev: React.MouseEvent) => {
    ev.preventDefault();
    const left = host.current?.getBoundingClientRect().left ?? 0;
    const right = host.current?.parentElement?.getBoundingClientRect().right ?? left + 1;
    const move = (m: MouseEvent) => setRatio(Math.max(0.15, Math.min(0.85, (m.clientX - left) / Math.max(1, right - left))));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const hideText = showPreview && view === "preview";
  // The SVG preview reloads when the text does.
  const svgVersion = useMemo(() => Date.now(), [content?.content]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="hf-viewer">
      <div className="hf-viewer-body">
        {blame && editorRef.current && !note && !hideText && <BlameGutter root={root} tab={tab} blame={blame} editor={editorRef.current} tick={tick} />}
        <div
          ref={host}
          className={`hf-editor ${hideText ? "hf-editor-hidden" : ""}`}
          aria-hidden={hideText || undefined}
          style={{ display: note ? "none" : "block", flex: split ? `${ratio} 1 0` : undefined }}
        />
        {split && <div className="splitter" onMouseDown={startSplitResize} />}
        {showPreview && !markdown && (
          <div className="hf-svg-preview" style={split ? { flex: `${1 - ratio} 1 0` } : undefined}>
            {/* Shown from the file, as <img>: scripts in the SVG don't run. */}
            <ImageView url={mediaUrl(root, rev, tab.path, svgVersion)} />
          </div>
        )}
        {showPreview && markdown && (
          <MarkdownPreview
            root={root}
            rev={rev}
            path={tab.path}
            text={content.content}
            scrollRef={previewEl}
            style={split ? { flex: `${1 - ratio} 1 0` } : undefined}
            onRendered={() => {
              sync.current?.invalidate();
              sync.current?.follow();
            }}
          />
        )}
        {note && <div className="diff-placeholder">{note}</div>}
      </div>
      {popup && (
        <ChangePopup
          root={root}
          path={tab.path}
          change={popup.change}
          x={popup.x}
          y={popup.y}
          onClose={() => setPopup(null)}
          onRolledBack={() => {
            setPopup(null);
            loadContent();
            loadChanges();
          }}
        />
      )}
    </div>
  );
}

function changeAtLine(changes: GutterChange[], line: number): GutterChange | undefined {
  return changes.find((c) => (c.kind === "deleted" ? Math.max(1, c.newStart) === line : line >= c.newStart && line < c.newStart + c.newLines));
}

// ---- change popup ----------------------------------------------------------

function ChangePopup({ root, path, change: c, x, y, onClose, onRolledBack }: { root: string; path: string; change: GutterChange; x: number; y: number; onClose: () => void; onRolledBack: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x + 6, top: y + 6 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(x + 6, window.innerWidth - r.width - 8)), top: Math.max(4, Math.min(y + 6, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    // A click on another marker replaces the popup instead of just closing it.
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".hf-gutter") && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  const canRollback = hasAction("rollback.hunk");
  const [busy, setBusy] = useState(false);
  const rollback = async () => {
    setBusy(true);
    try {
      await runAction("rollback.hunk", root, path, { oldStart: c.oldStart, oldLines: c.oldLines, newStart: c.newStart, newLines: c.newLines });
      onRolledBack();
    } catch (err) {
      notifyError("Rollback failed", err);
      setBusy(false);
    }
  };
  const what = c.kind === "added" ? `${c.newLines} added ${c.newLines === 1 ? "line" : "lines"}` : c.kind === "deleted" ? `${c.oldLines} deleted ${c.oldLines === 1 ? "line" : "lines"}` : `${c.newLines} changed ${c.newLines === 1 ? "line" : "lines"}`;
  return (
    <div ref={ref} className="hf-change-popup" style={pos} role="dialog" aria-label="Change">
      <div className="hf-change-head">
        <span className="muted small">{what}</span>
        <span className="spacer" />
        {canRollback && (
          <button className="small-btn" disabled={busy} onClick={rollback} title="Revert these lines to HEAD">
            Rollback
          </button>
        )}
        <button className="small-btn" onClick={() => openRevisionDiffDialog(root, { path, from: "HEAD", to: WORKTREE })}>
          Show Diff
        </button>
      </div>
      {c.oldLines > 0 ? <pre className="hf-change-old">{c.oldText.replace(/\n$/, "")}</pre> : <div className="muted small hf-change-none">New lines — nothing at HEAD</div>}
    </div>
  );
}

// ---- annotations -------------------------------------------------------------

const GUTTER_WIDTH = 210;

function shortDate(t: number) {
  const d = new Date(t * 1000);
  return d.toLocaleDateString(undefined, { year: "2-digit", month: "2-digit", day: "2-digit" });
}

function shortAuthor(name: string) {
  return name.length > 16 ? name.slice(0, 15) + "…" : name;
}

function commitTooltip(c: BlameCommit) {
  if (c.uncommitted) return "Not committed yet";
  return `${c.hash}\n${c.author} <${c.authorMail}>\n${new Date(c.authorTime * 1000).toLocaleString()}\n\n${c.summary}`;
}

function BlameGutter({ root, tab, blame, editor, tick }: { root: string; tab: ViewerTab; blame: Blame; editor: monaco.editor.IStandaloneCodeEditor; tick: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const commits = blame.commits ?? {};
  // Age shading: newest commits get the strongest tint.
  const age = useMemo(() => {
    const times = Array.from(new Set(Object.values(commits).filter((c) => c && !c.uncommitted).map((c) => c!.authorTime))).sort((a, b) => a - b);
    const rank = new Map(times.map((t, i) => [t, times.length > 1 ? i / (times.length - 1) : 1]));
    return (c: BlameCommit | undefined) => (c ? (rank.get(c.authorTime) ?? 1) : 0);
  }, [commits]);

  void tick; // re-render on scroll / layout
  const top0 = editor.getScrollTop();
  const height = editor.getLayoutInfo().height;
  const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
  const lines = editor.getModel()?.getLineCount() ?? 0;

  const items: React.ReactNode[] = [];
  for (const ch of blame.chunks ?? []) {
    if (ch.start > lines) break;
    const last = Math.min(lines, ch.start + ch.count - 1);
    const top = editor.getTopForLineNumber(ch.start) - top0;
    const bottom = editor.getTopForLineNumber(last) + lineHeight - top0;
    if (bottom < 0) continue;
    if (top > height) break;
    if (bottom - top < 1) continue; // folded away
    const c = commits[ch.hash];
    const t = age(c);
    const bg = c?.uncommitted ? "var(--hf-blame-uncommitted)" : `color-mix(in srgb, var(--hf-blame-tint) ${Math.round(6 + t * 30)}%, transparent)`;
    const textTop = Math.max(0, Math.min(-top, bottom - top - lineHeight));
    items.push(
      <div
        key={`${ch.hash}:${ch.start}`}
        className={`hf-blame-chunk ${hover === ch.hash ? "hover" : ""}`}
        style={{ top, height: bottom - top, background: bg }}
        title={c ? commitTooltip(c) : ch.hash}
        onMouseEnter={() => setHover(ch.hash)}
        onMouseLeave={() => setHover(null)}
        onClick={() => openBlameCommit(root, tab, ch, c)}
        onContextMenu={(e) => blameMenu(e, root, tab, ch, c, editor)}
      >
        <span className="hf-blame-text" style={{ top: textTop, lineHeight: `${lineHeight}px` }}>
          {c?.uncommitted ? (
            <span className="muted">Not committed</span>
          ) : (
            <>
              <span className="hf-blame-date">{c ? shortDate(c.authorTime) : ""}</span>
              <span className="hf-blame-author">{c ? shortAuthor(c.author) : ch.hash.slice(0, 8)}</span>
            </>
          )}
        </span>
      </div>,
    );
  }
  return (
    <div className="hf-blame" style={{ width: GUTTER_WIDTH }} aria-label="Annotations">
      {items}
    </div>
  );
}

function openBlameCommit(root: string, tab: ViewerTab, ch: BlameChunk, c: BlameCommit | undefined) {
  if (c?.uncommitted) {
    openRevisionDiffDialog(root, { path: tab.path, from: "HEAD", to: WORKTREE });
    return;
  }
  showCommit(root, ch.hash, c?.summary);
}

/** The line under the mouse inside a chunk. */
function lineAtY(editor: monaco.editor.IStandaloneCodeEditor, ch: BlameChunk, clientY: number, gutterTop: number) {
  const y = clientY - gutterTop + editor.getScrollTop();
  let line = ch.start;
  for (let l = ch.start; l < ch.start + ch.count; l++) {
    if (editor.getTopForLineNumber(l) <= y) line = l;
    else break;
  }
  return line;
}

function blameMenu(e: React.MouseEvent, root: string, tab: ViewerTab, ch: BlameChunk, c: BlameCommit | undefined, editor: monaco.editor.IStandaloneCodeEditor) {
  const gutterTop = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().top;
  const line = lineAtY(editor, ch, e.clientY, gutterTop);
  const prevRev = c?.previous || (c && !c.boundary && !c.uncommitted ? `${ch.hash}^` : "");
  const prevPath = c?.previousPath || ch.path || tab.path;
  const items: (MenuItem | false)[] = [
    !c?.uncommitted && { label: "Show Commit Details", onClick: () => showCommit(root, ch.hash, c?.summary) },
    {
      label: "Show Diff",
      onClick: () =>
        c?.uncommitted
          ? openRevisionDiffDialog(root, { path: tab.path, from: "HEAD", to: WORKTREE })
          : openRevisionDiffDialog(root, { path: ch.path || tab.path, oldPath: c?.previousPath || undefined, from: c?.previous ?? "", to: ch.hash }),
    },
    {
      label: "Annotate Previous Revision",
      disabled: !prevRev,
      onClick: () => openViewerTab(root, prevPath, { rev: prevRev, annotate: true, line: c?.uncommitted ? line : ch.origStart + (line - ch.start) }),
    },
    !c?.uncommitted && { label: "Copy Revision Number", onClick: () => copyText(ch.hash, "Revision copied") },
    { separator: true },
    { label: "Close Annotations", onClick: () => setAnnotate(root, tab.key, false) },
  ];
  showContextMenu(e, items);
}
