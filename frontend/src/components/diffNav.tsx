import { useEffect, useRef, useState, type RefObject } from "react";
import { monaco } from "../monaco";

export type Dir = "next" | "previous";

/** Lines of a change on each side (first, last), or null where it has none. */
export interface ChangeSpan {
  mod: [number, number] | null;
  orig: [number, number] | null;
}

export interface ChangeNavOptions {
  /** Lines in the new version where the changes start, sorted. Default: the editor's own diff. */
  anchors?: () => number[];
  /** The change at an anchor, for the flash. Default: from the editor's own diff. */
  changeAt?: (line: number) => ChangeSpan | undefined;
  /**
   * Past the first or last change: move to the previous or next file; false at the end of the list.
   * As in GoLand, the first press past the end only says so; the second one moves.
   */
  onNavigateFile?: (dir: Dir) => boolean;
  /** Name of the file onNavigateFile would move to, or null when there is none. */
  adjacentFile?: (dir: Dir) => string | null;
  /** Moving to a change also focuses the editor (so the caret shows). */
  focus?: boolean;
  /** The old side is shown next to the new one. */
  sideBySide?: boolean;
}

/** How long the "press again for the next file" hint stays (and the second press counts). */
const HINT_MS = 4000;
const FLASH_MS = 1200;

/** Where the editor's changes start in the new version, sorted. */
export function lineChangeAnchors(e: monaco.editor.IStandaloneDiffEditor | null): number[] {
  return [...new Set((e?.getLineChanges() ?? []).map((c) => Math.max(1, c.modifiedStartLineNumber)))].sort((a, b) => a - b);
}

function lineChangeAt(e: monaco.editor.IStandaloneDiffEditor | null, line: number): ChangeSpan {
  const c = e?.getLineChanges()?.find((x) => Math.max(1, x.modifiedStartLineNumber) === line);
  if (!c) return { mod: [line, line], orig: null };
  return {
    mod: c.modifiedEndLineNumber > 0 ? [c.modifiedStartLineNumber, c.modifiedEndLineNumber] : null,
    orig: c.originalEndLineNumber > 0 ? [c.originalStartLineNumber, c.originalEndLineNumber] : null,
  };
}

/**
 * ↑/↓ (F7/⇧F7) through the changes of a Monaco diff: the caret goes to the
 * change, which flashes; past the last one a hint asks to press again for the
 * next file. `file` identifies the file shown: a second press counts only on
 * the same one.
 */
export function useChangeNavigation(editor: RefObject<monaco.editor.IStandaloneDiffEditor | null>, options: ChangeNavOptions, file: string | undefined) {
  const opts = useRef(options);
  opts.current = options;
  const pendingJump = useRef<"first" | "last">("first");
  /** The move to another file came from the toolbar: the editor takes the focus there too. */
  const pendingFocus = useRef(false);
  const pendingSub = useRef<monaco.IDisposable | null>(null);
  const flash = useRef<{ e: monaco.editor.IStandaloneDiffEditor; mod: monaco.editor.IEditorDecorationsCollection; orig: monaco.editor.IEditorDecorationsCollection } | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const armed = useRef<Dir | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef<number | undefined>(undefined);

  const anchors = () => opts.current.anchors?.() ?? lineChangeAnchors(editor.current);

  // Collections belong to one editor: it is created again when effects run twice (React StrictMode).
  const collections = () => {
    const e = editor.current;
    if (!e) return null;
    if (flash.current?.e !== e) flash.current = { e, mod: e.getModifiedEditor().createDecorationsCollection(), orig: e.getOriginalEditor().createDecorationsCollection() };
    return flash.current;
  };

  const reveal = (line: number, focus = false) => {
    const e = editor.current;
    if (!e) return;
    const m = e.getModifiedEditor();
    m.setPosition({ lineNumber: line, column: 1 });
    m.revealLineInCenter(line);
    if (focus || opts.current.focus) m.focus();
    // Mark the change for a moment, so the eye finds where the caret went.
    const span = opts.current.changeAt?.(line) ?? lineChangeAt(e, line);
    const deco = (r: [number, number] | null): monaco.editor.IModelDeltaDecoration[] =>
      r ? [{ range: new monaco.Range(r[0], 1, r[1], 1), options: { isWholeLine: true, className: "qc-hunk-flash" } }] : [];
    const c = collections();
    c?.mod.set(deco(span.mod));
    c?.orig.set(opts.current.sideBySide !== false || !span.mod ? deco(span.orig) : []);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      flash.current?.mod.clear();
      flash.current?.orig.clear();
    }, FLASH_MS);
  };

  const disarm = () => {
    armed.current = null;
    window.clearTimeout(hintTimer.current);
    setHint(null);
  };

  const goToDiff = (target: Dir, focus = false) => {
    const e = editor.current;
    if (!e) return;
    const list = anchors();
    const pos = e.getModifiedEditor().getPosition()?.lineNumber ?? 0;
    const found = target === "next" ? list.find((a) => a > pos) : [...list].reverse().find((a) => a < pos);
    if (found !== undefined) {
      disarm();
      return reveal(found, focus);
    }
    const o = opts.current;
    const other = o.onNavigateFile ? (o.adjacentFile?.(target) ?? null) : null;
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
        if (focus || o.focus) e.getModifiedEditor().focus();
        return;
      }
      disarm();
      pendingJump.current = target === "next" ? "first" : "last";
      pendingFocus.current = focus;
      if (o.onNavigateFile!(target)) return;
      pendingJump.current = "first";
      pendingFocus.current = false;
    }
    if (list.length > 0) reveal(target === "next" ? list[0] : list[list.length - 1], focus);
  };

  /**
   * Call after giving the editor another file: once its diff is computed, go
   * to the first change (or the last one, coming back with ↑).
   */
  const revealOnLoad = () => {
    const e = editor.current;
    if (!e) return;
    const where = pendingJump.current;
    const focus = pendingFocus.current;
    pendingJump.current = "first";
    pendingFocus.current = false;
    pendingSub.current?.dispose();
    const sub = e.onDidUpdateDiff(() => {
      sub.dispose();
      pendingSub.current = null;
      // The editor may just have been shown again (it is hidden while a file loads): measure it first.
      e.layout();
      const list = anchors();
      if (list.length > 0) reveal(where === "first" ? list[0] : list[list.length - 1], focus);
      else if (focus) e.getModifiedEditor().focus();
    });
    pendingSub.current = sub;
  };

  const goRef = useRef(goToDiff);
  goRef.current = goToDiff;

  useEffect(() => disarm, [file]);
  useEffect(
    () => () => {
      window.clearTimeout(flashTimer.current);
      window.clearTimeout(hintTimer.current);
      pendingSub.current?.dispose();
    },
    [],
  );

  return {
    /** Stable: safe to call from Monaco commands registered once. */
    goToDiff: (target: Dir, focus?: boolean) => goRef.current(target, focus),
    revealOnLoad,
    hint: hint ? (
      <div className="qc-diff-hint" role="status">
        {hint}
      </div>
    ) : null,
  };
}
