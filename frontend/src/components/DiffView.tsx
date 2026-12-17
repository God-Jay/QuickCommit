import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { ChangesService } from "../../bindings/quickcommit";
import type { Change, DiffContent, FileHunks, FileSelection, Hunk } from "../../bindings/quickcommit/internal/git/models";
import { languageFor, monaco } from "../monaco";
import { ArrowDown, ArrowUp } from "../icons";
import { errorMessage, usePersistentState } from "../util";
import { hunkAnchor, hunkOldAnchor, hunkRange, hunkState, hunksSelection, lineIncluded, linesSelection, setHunk, setLines, type Inclusion } from "./changes/selection";
import "./changes/changes.css";

export interface DiffViewHandle {
  goToDiff(target: "next" | "previous"): void;
}

/** How long the "press again for the next file" hint stays (and the second press counts). */
const HINT_MS = 4000;
const FLASH_MS = 1200;

interface Props {
  root: string;
  change: Change | null;
  /** Bumped after a refresh so the open file is reloaded from disk. */
  version: number;
  dark: boolean;
  /** What the commit takes of this file. Without it the diff has no checkboxes. */
  inclusion?: Inclusion;
  onInclusionChange?: (path: string, fh: FileHunks, inc: Inclusion) => void;
  /** Called with every diff loaded, so selections can be checked against its hash. */
  onHunksLoaded?: (path: string, fh: FileHunks) => void;
  /** Roll back part of the file; `what` describes it for the confirmation. */
  onRollback?: (path: string, sel: FileSelection, what: string) => void;
  /** Shelve some changes of the file (they are rolled back after shelving). */
  onShelve?: (path: string, sel: FileSelection) => void;
  /**
   * F7 past the last change: move to the next (or previous) file. Returns false at the end of the list.
   * As in GoLand, the first press past the end only says so; the second one moves.
   */
  onNavigateFile?: (dir: "next" | "previous") => boolean;
  /** Name of the file onNavigateFile would move to, or null when there is none. */
  adjacentFile?: (dir: "next" | "previous") => string | null;
  /** ⌥← and ⌥→ in the editor call onNavigateFile (the diff window; the commit tool keeps word moves). */
  fileKeys?: boolean;
  /** Toolbar items after the change arrows (the diff window's file navigator). */
  toolbarExtra?: ReactNode;
  /**
   * Focus the editor whenever a file is shown and the focus is not on something
   * else: on the page, or on an element around the view.
   */
  autoFocus?: boolean;
}

type Load =
  | { kind: "empty" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; diff: DiffContent; hunks: FileHunks };

const STATUS_LABEL: Record<string, string> = {
  modified: "Modified",
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  untracked: "Unversioned",
  conflict: "Conflict",
};

const { GUTTER_GLYPH_MARGIN, GUTTER_LINE_DECORATIONS } = monaco.editor.MouseTargetType;

/**
 * Side-by-side or unified diff of one file: HEAD on the left, working tree on
 * the right. With an inclusion it shows, as GoLand does, a checkbox per hunk
 * right of the new line numbers (and, on hover, one per changed line), and a
 * rollback arrow per hunk on the HEAD side.
 */
export const DiffView = forwardRef<DiffViewHandle, Props>(function DiffView(props, ref) {
  const { root, change, version, dark, inclusion } = props;
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [load, setLoad] = useState<Load>({ kind: "empty" });
  const [sideBySide, setSideBySide] = usePersistentState("qc.diff.sideBySide", true);
  const [ignoreWhitespace, setIgnoreWhitespace] = usePersistentState("qc.diff.ignoreWhitespace", false);
  const [collapseUnchanged, setCollapseUnchanged] = usePersistentState("qc.diff.collapseUnchanged", false);

  // Monaco handlers are registered once; they read the current state from here.
  const live = useRef({ props, hunks: null as FileHunks | null, text: false, sideBySide: true });
  live.current.props = props;
  live.current.hunks = load.kind === "ready" ? load.hunks : null;
  live.current.text = load.kind === "ready" && !load.diff.binary && !load.diff.tooLarge && !load.diff.submodule;
  live.current.sideBySide = sideBySide;
  const pendingJump = useRef<"first" | "last">("first");
  const fileKeys = useRef<monaco.editor.IContextKey<boolean>[]>([]);
  const flash = useRef<{ mod?: monaco.editor.IEditorDecorationsCollection; orig?: monaco.editor.IEditorDecorationsCollection }>({});
  const decos = useRef<{ mod?: monaco.editor.IEditorDecorationsCollection; orig?: monaco.editor.IEditorDecorationsCollection }>({});

  const anchors = (): number[] => {
    const e = editor.current;
    const fh = live.current.hunks;
    if (!live.current.text) return [];
    let list: number[];
    if (fh && (fh.hunks?.length ?? 0) > 0) list = fh.hunks!.map(hunkAnchor);
    else list = (e?.getLineChanges() ?? []).map((c) => Math.max(1, c.modifiedStartLineNumber));
    return [...new Set(list)].sort((a, b) => a - b);
  };

  /** Lines of the change at an anchor, on each side, for the flash. */
  const changeLines = (line: number): { mod: [number, number] | null; orig: [number, number] | null } => {
    const h = live.current.hunks?.hunks?.find((x) => hunkAnchor(x) === line);
    if (h) {
      return {
        mod: h.newLines > 0 ? [h.newStart, h.newStart + h.newLines - 1] : null,
        orig: h.oldLines > 0 ? [h.oldStart, h.oldStart + h.oldLines - 1] : null,
      };
    }
    const c = editor.current?.getLineChanges()?.find((x) => Math.max(1, x.modifiedStartLineNumber) === line);
    if (!c) return { mod: [line, line], orig: null };
    return {
      mod: c.modifiedEndLineNumber > 0 ? [c.modifiedStartLineNumber, c.modifiedEndLineNumber] : null,
      orig: c.originalEndLineNumber > 0 ? [c.originalStartLineNumber, c.originalEndLineNumber] : null,
    };
  };

  const flashTimer = useRef<number | undefined>(undefined);
  const reveal = (line: number, focus = false) => {
    const e = editor.current;
    const m = e?.getModifiedEditor();
    if (!e || !m) return;
    m.setPosition({ lineNumber: line, column: 1 });
    m.revealLineInCenter(line);
    if (focus || live.current.props.autoFocus) m.focus();
    // Mark the change for a moment, so the eye finds where the caret went.
    const { mod: modLines, orig: origLines } = changeLines(line);
    const deco = (r: [number, number] | null): monaco.editor.IModelDeltaDecoration[] =>
      r ? [{ range: new monaco.Range(r[0], 1, r[1], 1), options: { isWholeLine: true, className: "qc-hunk-flash" } }] : [];
    flash.current.mod?.set(deco(modLines));
    flash.current.orig?.set(live.current.sideBySide || !modLines ? deco(origLines) : []);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      flash.current.mod?.clear();
      flash.current.orig?.clear();
    }, FLASH_MS);
  };

  // Past the first or last change: which way the next press moves to another file.
  const armed = useRef<"next" | "previous" | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef<number | undefined>(undefined);
  const disarm = () => {
    armed.current = null;
    window.clearTimeout(hintTimer.current);
    setHint(null);
  };

  const goToDiff = (target: "next" | "previous", focus = false) => {
    const e = editor.current;
    if (!e) return;
    const list = anchors();
    const pos = e.getModifiedEditor().getPosition()?.lineNumber ?? 0;
    const found = target === "next" ? list.find((a) => a > pos) : [...list].reverse().find((a) => a < pos);
    if (found !== undefined) {
      disarm();
      return reveal(found, focus);
    }
    const p = live.current.props;
    const other = p.onNavigateFile ? (p.adjacentFile?.(target) ?? null) : null;
    if (other !== null) {
      if (armed.current !== target) {
        armed.current = target;
        setHint(
          target === "next"
            ? `This is the last change. Press ↓ or F7 again to go to the next file, ${other}`
            : `This is the first change. Press ↑ or ⇧F7 again to go to the previous file, ${other}`,
        );
        window.clearTimeout(hintTimer.current);
        hintTimer.current = window.setTimeout(disarm, HINT_MS);
        if (focus || p.autoFocus) e.getModifiedEditor().focus();
        return;
      }
      disarm();
      pendingJump.current = target === "next" ? "first" : "last";
      if (p.onNavigateFile!(target)) return;
      pendingJump.current = "first";
    }
    if (list.length > 0) reveal(target === "next" ? list[0] : list[list.length - 1], focus);
  };
  const goRef = useRef(goToDiff);
  goRef.current = goToDiff;

  useImperativeHandle(ref, () => ({ goToDiff: (t) => goRef.current(t) }));

  // A press counts as the second one only on the same file.
  useEffect(() => disarm, [change?.path]);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  // Create the editor once.
  useEffect(() => {
    if (!host.current) return;
    const e = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderOverviewRuler: true,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
      renderMarginRevertIcon: false,
      renderIndicators: false,
      glyphMargin: true,
      lineDecorationsWidth: 22,
      useInlineViewWhenSpaceIsLimited: false,
      diffAlgorithm: "advanced",
    });
    editor.current = e;
    const mod = e.getModifiedEditor();
    const orig = e.getOriginalEditor();
    // Collections belong to this editor: effects can run twice (React
    // StrictMode), and a collection of a disposed editor draws nothing.
    decos.current = { mod: mod.createDecorationsCollection(), orig: orig.createDecorationsCollection() };
    flash.current = { mod: mod.createDecorationsCollection(), orig: orig.createDecorationsCollection() };

    const findLine = (side: "+" | "-", line: number): [Hunk, number] | null => {
      for (const h of live.current.hunks?.hunks ?? []) {
        const i = (h.lines ?? []).findIndex((l) => l.kind === side && (side === "+" ? l.newLine : l.oldLine) === line);
        if (i >= 0) return [h, i];
      }
      return null;
    };
    const linesIn = (side: "+" | "-", ed: monaco.editor.ICodeEditor): [Hunk, number][] => {
      const out: [Hunk, number][] = [];
      for (const s of ed.getSelections() ?? []) {
        for (let l = s.startLineNumber; l <= s.endLineNumber; l++) {
          const hit = findLine(side, l);
          if (hit) out.push(hit);
        }
      }
      return out;
    };
    const toggleLines = (lines: [Hunk, number][], on?: boolean) => {
      const { props: p, hunks: fh } = live.current;
      if (!fh || !fh.selectable || !p.inclusion || !p.onInclusionChange || lines.length === 0) return;
      const value = on ?? !lineIncluded(lines[0][0], lines[0][1], p.inclusion);
      p.onInclusionChange(fh.path, fh, setLines(fh, p.inclusion, lines, value));
    };
    const rollbackLines = (lines: [Hunk, number][]) => {
      const { props: p, hunks: fh } = live.current;
      if (!fh || !fh.selectable || !p.onRollback || lines.length === 0) return;
      p.onRollback(fh.path, linesSelection(fh, lines), lines.length === 1 ? "the selected line" : `${lines.length} selected lines`);
    };

    // As in GoLand's diff actions: every change the selection touches, whole.
    const shelveChanges = (lines: [Hunk, number][]) => {
      const { props: p, hunks: fh } = live.current;
      if (!fh || !fh.selectable || !p.onShelve || lines.length === 0) return;
      p.onShelve(fh.path, hunksSelection(fh, [...new Set(lines.map(([h]) => h))]));
    };
    const onGutter = (side: "+" | "-", ed: monaco.editor.ICodeEditor) =>
      ed.onMouseDown((ev) => {
        const t = ev.target;
        const line = t.position?.lineNumber;
        if (!line) return;
        const { props: p, hunks: fh } = live.current;
        if (!fh || !fh.selectable) return;
        const hunks = fh.hunks ?? [];
        // As in GoLand: a hunk's checkbox sits right of the new line numbers,
        // its rollback arrow on the HEAD side (left of the line numbers in the
        // unified view), so the two are never next to each other.
        if (t.type === GUTTER_GLYPH_MARGIN) {
          const unified = !live.current.sideBySide;
          const h = side === "-" ? hunks.find((x) => hunkOldAnchor(x) === line) : unified ? hunks.find((x) => hunkAnchor(x) === line) : undefined;
          if (!h) return;
          p.onRollback?.(fh.path, hunksSelection(fh, [h]), `the change at ${hunkRange(h)}`);
          ev.event.preventDefault();
        } else if (t.type === GUTTER_LINE_DECORATIONS) {
          const h = side === "+" ? hunks.find((x) => hunkAnchor(x) === line) : undefined;
          if (h) {
            if (p.inclusion && p.onInclusionChange) p.onInclusionChange(fh.path, fh, setHunk(fh, p.inclusion, h, hunkState(h, p.inclusion) !== "checked"));
            ev.event.preventDefault();
            return;
          }
          const hit = findLine(side, line);
          if (hit) {
            toggleLines([hit]);
            ev.event.preventDefault();
          }
        }
      });
    const subs = [onGutter("+", mod), onGutter("-", orig)];

    // Context menu and keys on both sides.
    for (const [side, ed] of [["+", mod], ["-", orig]] as const) {
      ed.addAction({
        id: "qc.includeLines",
        label: "Include Selected Lines in Commit",
        contextMenuGroupId: "1_qc",
        contextMenuOrder: 1,
        precondition: undefined,
        run: () => toggleLines(linesIn(side, ed), true),
      });
      ed.addAction({
        id: "qc.excludeLines",
        label: "Exclude Selected Lines from Commit",
        contextMenuGroupId: "1_qc",
        contextMenuOrder: 2,
        run: () => toggleLines(linesIn(side, ed), false),
      });
      ed.addAction({
        id: "qc.rollbackLines",
        label: "Rollback Selected Lines…",
        contextMenuGroupId: "1_qc",
        contextMenuOrder: 3,
        run: () => rollbackLines(linesIn(side, ed)),
      });
      ed.addAction({
        id: "qc.shelveChanges",
        label: "Shelve Selected Changes…",
        contextMenuGroupId: "1_qc",
        contextMenuOrder: 4,
        run: () => shelveChanges(linesIn(side, ed)),
      });
      ed.addCommand(monaco.KeyCode.F7, () => goRef.current("next"));
      ed.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F7, () => goRef.current("previous"));
      ed.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow, () => live.current.props.onNavigateFile?.("previous"), "qcFileKeys");
      ed.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.RightArrow, () => live.current.props.onNavigateFile?.("next"), "qcFileKeys");
    }
    fileKeys.current = [mod.createContextKey("qcFileKeys", false), orig.createContextKey("qcFileKeys", false)];

    return () => {
      subs.forEach((s) => s.dispose());
      decos.current = {};
      flash.current = {};
      const model = e.getModel();
      e.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    fileKeys.current.forEach((k) => k.set(!!props.fileKeys));
  }, [props.fileKeys]);

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  useEffect(() => {
    editor.current?.updateOptions({
      renderSideBySide: sideBySide,
      ignoreTrimWhitespace: ignoreWhitespace,
      hideUnchangedRegions: { enabled: collapseUnchanged, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
    });
  }, [sideBySide, ignoreWhitespace, collapseUnchanged]);

  // Load the selected file; ignore answers that arrive after the selection moved on.
  useEffect(() => {
    if (!change) {
      setLoad({ kind: "empty" });
      return;
    }
    let stale = false;
    setLoad((prev) => (prev.kind === "ready" && prev.diff.path === change.path ? prev : { kind: "loading" }));
    ChangesService.FileHunks(root, change)
      .then((res) => {
        if (stale || !res?.diff || !res.hunks) return;
        setLoad({ kind: "ready", diff: res.diff, hunks: res.hunks });
        live.current.props.onHunksLoaded?.(change.path, res.hunks);
      })
      .catch((err) => !stale && setLoad({ kind: "error", message: errorMessage(err) }));
    return () => {
      stale = true;
    };
  }, [root, change, version]);

  // Swap models when content arrives.
  useEffect(() => {
    const e = editor.current;
    if (!e || load.kind !== "ready") return;
    const d = load.diff;
    if (d.binary || d.tooLarge || d.submodule) return;
    const prev = e.getModel();
    const lang = languageFor(d.path);
    const sameFile = prev?.modified.uri.path === `/${d.path}`;
    if (sameFile && prev && prev.original.getValue() === d.original && prev.modified.getValue() === d.modified) return;
    const stamp = Date.now();
    // It was hidden while the file loaded: measure it again before revealing a line.
    e.layout();
    e.setModel({
      original: monaco.editor.createModel(d.original, lang, monaco.Uri.from({ scheme: "head", path: `/${d.path}`, query: String(stamp) })),
      modified: monaco.editor.createModel(d.modified, lang, monaco.Uri.from({ scheme: "work", path: `/${d.path}`, query: String(stamp) })),
    });
    prev?.original.dispose();
    prev?.modified.dispose();
    const focused = document.activeElement;
    if (live.current.props.autoFocus && (!focused || focused === document.body || focused.contains(host.current))) e.getModifiedEditor().focus();
    if (!sameFile) {
      // Jump to the first (or, coming back with ⇧F7, the last) change once the diff is laid out.
      const where = pendingJump.current;
      pendingJump.current = "first";
      const sub = e.onDidUpdateDiff(() => {
        sub.dispose();
        const list = anchors();
        if (list.length > 0) reveal(where === "first" ? list[0] : list[list.length - 1]);
        else e.goToDiff("next");
      });
    }
  }, [load]);

  // Checkboxes, rollback buttons and dimmed excluded lines.
  useEffect(() => {
    const e = editor.current;
    const { mod: modDecos, orig: origDecos } = decos.current;
    if (!e || !modDecos || !origDecos) return;
    const mod = e.getModifiedEditor();
    const orig = e.getOriginalEditor();
    const modList: monaco.editor.IModelDeltaDecoration[] = [];
    const origList: monaco.editor.IModelDeltaDecoration[] = [];
    const fh = load.kind === "ready" ? load.hunks : null;
    const modModel = mod.getModel();
    const origModel = orig.getModel();
    const sameModel = load.kind === "ready" && modModel?.uri.path === `/${load.diff.path}`;
    if (fh && fh.selectable && sameModel && modModel && origModel) {
      const checkable = !!inclusion && !!props.onInclusionChange;
      const point = (line: number) => new monaco.Range(line, 1, line, 1);
      const whole = (m: monaco.editor.ITextModel, line: number) => new monaco.Range(line, 1, line, m.getLineMaxColumn(line));
      for (const h of fh.hunks ?? []) {
        const anchor = hunkAnchor(h);
        if (anchor > modModel.getLineCount()) continue;
        const st = checkable ? hunkState(h, inclusion!) : "checked";
        if (checkable) {
          // The hunk's checkbox, right of the new line numbers (GoLand's place).
          modList.push({
            range: point(anchor),
            options: {
              linesDecorationsClassName: `qc-hunk-box qc-${st}`,
              linesDecorationsTooltip: st === "checked" ? "Exclude this change from the commit" : "Include this change in the commit",
            },
          });
        }
        if (props.onRollback) {
          // Its rollback arrow: on the HEAD side, or left of the line numbers when unified.
          const oldAnchor = hunkOldAnchor(h);
          const [list, line] = sideBySide && oldAnchor <= origModel.getLineCount() ? [origList, oldAnchor] : [modList, anchor];
          list.push({
            range: point(line),
            options: {
              glyphMarginClassName: "qc-glyph qc-hunk-rollback",
              glyphMarginHoverMessage: { value: "Rollback this change" },
            },
          });
        }
        if (!checkable) continue;
        (h.lines ?? []).forEach((l, i) => {
          const on = lineIncluded(h, i, inclusion!);
          const [list, m, line] = l.kind === "+" ? [modList, modModel, l.newLine] : [origList, origModel, l.oldLine];
          if (line < 1 || line > m.getLineCount()) return;
          // Line checkboxes share the column with the hunk's: none on its line.
          // They show on hover, and always while the hunk is partly included.
          const box = !(l.kind === "+" && line === anchor);
          list.push({
            range: whole(m, line),
            options: {
              linesDecorationsClassName: box ? `qc-line-check ${on ? "qc-checked" : "qc-unchecked"} ${st === "mixed" ? "qc-show" : ""}` : undefined,
              linesDecorationsTooltip: box ? (on ? "Exclude this line from the commit" : "Include this line in the commit") : undefined,
              inlineClassName: on ? undefined : "qc-excluded",
            },
          });
        });
      }
    }
    modDecos.set(modList);
    origDecos.set(origList);
  }, [load, inclusion, props.onInclusionChange, props.onRollback, sideBySide]);

  const showEditor = load.kind === "ready" && !load.diff.binary && !load.diff.tooLarge && !load.diff.submodule;
  let placeholder = "";
  if (load.kind === "empty") placeholder = "Select a file to see its changes";
  else if (load.kind === "loading") placeholder = "Loading…";
  else if (load.kind === "error") placeholder = load.message;
  else if (load.diff.submodule) placeholder = "Submodule changes are not previewed";
  else if (load.diff.binary) placeholder = "Binary file — no text preview";
  else if (load.diff.tooLarge) placeholder = "File is too large to preview";

  let summary = "";
  if (load.kind === "ready" && inclusion && typeof inclusion === "object") {
    const hs = load.hunks.hunks ?? [];
    const n = hs.filter((h) => hunkState(h, inclusion) !== "unchecked").length;
    summary = `${n} of ${hs.length} ${hs.length === 1 ? "change" : "changes"} included`;
  }

  return (
    <section className="diff">
      <header className="diff-toolbar">
        {/* Not disabled while a file loads: a disabled button drops the focus (and with it Esc). */}
        <button className="icon-btn" title="Previous change (⇧F7)" onClick={() => goToDiff("previous", true)} disabled={!showEditor && !props.onNavigateFile}>
          <ArrowUp />
        </button>
        <button className="icon-btn" title="Next change (F7)" onClick={() => goToDiff("next", true)} disabled={!showEditor && !props.onNavigateFile}>
          <ArrowDown />
        </button>
        <span className="sep" />
        {props.toolbarExtra && (
          <>
            {props.toolbarExtra}
            <span className="sep" />
          </>
        )}
        <select value={sideBySide ? "side" : "unified"} onChange={(e) => setSideBySide(e.target.value === "side")} title="Viewer mode">
          <option value="side">Side-by-side</option>
          <option value="unified">Unified</option>
        </select>
        <label className="toggle" title="Ignore leading and trailing whitespace">
          <input type="checkbox" checked={ignoreWhitespace} onChange={(e) => setIgnoreWhitespace(e.target.checked)} />
          Ignore whitespace
        </label>
        <label className="toggle" title="Collapse unchanged fragments">
          <input type="checkbox" checked={collapseUnchanged} onChange={(e) => setCollapseUnchanged(e.target.checked)} />
          Collapse unchanged
        </label>
        <span className="diff-title">
          {summary && <span className="qc-diff-summary">{summary}</span>}
          {change && (
            <>
              <span className={`badge st-${change.status}`}>{STATUS_LABEL[change.status] ?? change.status}</span>
              <span className="path">{change.origPath ? `${change.origPath} → ${change.path}` : change.path}</span>
            </>
          )}
        </span>
      </header>
      <div className="diff-body">
        <div ref={host} className="diff-editor" style={{ display: showEditor ? "block" : "none" }} />
        {!showEditor && <div className={`diff-placeholder ${load.kind === "error" ? "error" : ""}`}>{placeholder}</div>}
        {hint && (
          <div className="qc-diff-hint" role="status">
            {hint}
          </div>
        )}
      </div>
    </section>
  );
});
