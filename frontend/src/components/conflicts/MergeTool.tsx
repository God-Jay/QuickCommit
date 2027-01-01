import { currentTheme } from "../../theme";
import { useEffect, useMemo, useRef, useState } from "react";
import { ConflictService } from "../../../bindings/quickcommit";
import { ChunkKind, type MergeChunk, type MergeInput } from "../../../bindings/quickcommit/internal/git/models";
import { languageFor, monaco } from "../../monaco";
import { confirm } from "../../ui/confirm";
import { showContextMenu } from "../../ui/ContextMenu";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notifyError } from "../../ui/toast";
import { usePersistentState } from "../../util";
import "./conflicts.css";

/** How a chunk was resolved in the result; null = not yet. */
type Resolution = null | "left" | "right" | "left-right" | "right-left" | "ignored";

interface Chunk {
  c: MergeChunk;
  kind: ChunkKind;
  res: Resolution;
  /** Character offsets of this chunk's text in the result editor, [start, end). */
  start: number;
  end: number;
}

interface HistoryEntry {
  items: { idx: number; prev: Resolution; next: Resolution }[];
  before: number; // alternative version id before the edit
  after: number;
}

const LINE_HEIGHT = 20;

const editorOptions: monaco.editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  scrollBeyondLastLine: false,
  minimap: { enabled: false },
  fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
  fontSize: 13,
  lineHeight: LINE_HEIGHT,
  glyphMargin: true,
  lineDecorationsWidth: 14,
  wordWrap: "off",
  folding: false,
};

export interface MergeSides {
  ours: string;
  theirs: string;
}

/**
 * Opens the three-pane merge tool for one conflicted file. Resolves true
 * when the file was resolved (saved and added).
 */
export async function openMergeTool(root: string, path: string, sides: MergeSides): Promise<boolean> {
  let input: MergeInput | null;
  try {
    input = await ConflictService.MergeInput(root, path);
  } catch (err) {
    notifyError(`Can't merge ${path}`, err);
    return false;
  }
  if (!input) return false;
  const done = await openDialog<boolean>((close) => <MergeTool root={root} input={input} sides={sides} close={close} />);
  return done === true;
}

const textOf = (lines: string[] | null, a: number, b: number) => (lines ?? []).slice(a, b).join("");

function MergeTool({ root, input, sides, close }: { root: string; input: MergeInput; sides: MergeSides; close: (v?: boolean) => void }) {
  const leftHost = useRef<HTMLDivElement>(null);
  const centreHost = useRef<HTMLDivElement>(null);
  const rightHost = useRef<HTMLDivElement>(null);
  const eds = useRef<{ left: monaco.editor.IStandaloneCodeEditor; centre: monaco.editor.IStandaloneCodeEditor; right: monaco.editor.IStandaloneCodeEditor } | null>(null);
  const chunks = useRef<Chunk[]>([]);
  const current = useRef<number>(-1);
  const applying = useRef(false);
  const undo = useRef<HistoryEntry[]>([]);
  const redo = useRef<HistoryEntry[]>([]);
  const touched = useRef(false);
  const redecorate = useRef<() => void>(() => {});
  const [, setVersion] = useState(0);
  const [autoApply, setAutoApply] = usePersistentState("qc.merge.autoApply", true);
  const [saving, setSaving] = useState(false);
  const bump = () => setVersion((v) => v + 1);

  // One line ending for all three versions: Monaco normalizes a model to a
  // single EOL, and chunk offsets must match the editor's text exactly.
  const { ours, theirs, base } = useMemo(() => {
    const all = [...(input.oursLines ?? []), ...(input.theirsLines ?? []), ...(input.baseLines ?? [])];
    const crlf = all.filter((l) => l.endsWith("\r\n")).length;
    const eol = crlf > all.length - crlf ? "\r\n" : "\n";
    const norm = (l: string) => {
      const body = l.endsWith("\r\n") ? l.slice(0, -2) : l.endsWith("\n") ? l.slice(0, -1) : null;
      return body === null ? l : body + eol;
    };
    return { ours: (input.oursLines ?? []).map(norm), theirs: (input.theirsLines ?? []).map(norm), base: (input.baseLines ?? []).map(norm) };
  }, [input]);

  const textFor = (ch: Chunk, res: Resolution): string => {
    const l = textOf(ours, ch.c.oursStart, ch.c.oursEnd);
    const r = textOf(theirs, ch.c.theirsStart, ch.c.theirsEnd);
    switch (res) {
      case "left":
        return l;
      case "right":
        return r;
      case "left-right":
        return l + r;
      case "right-left":
        return r + l;
    }
    return textOf(base, ch.c.baseStart, ch.c.baseEnd);
  };

  // ---- set up the editors once ----
  useEffect(() => {
    if (!leftHost.current || !centreHost.current || !rightHost.current) return;
    monaco.editor.setTheme(currentTheme() === "dark" ? "vs-dark" : "vs");
    const lang = languageFor(input.path);

    // The result starts from base, with the non-conflicting changes applied
    // when that option is on.
    let text = "";
    chunks.current = (input.chunks ?? []).map((c) => {
      const ch: Chunk = { c, kind: c.kind, res: null, start: 0, end: 0 };
      if (c.kind !== ChunkKind.ChunkEqual && c.kind !== ChunkKind.ChunkConflict && autoApply) {
        ch.res = c.kind === ChunkKind.ChunkTheirs ? "right" : "left";
      }
      const t = c.kind === ChunkKind.ChunkEqual ? textOf(base, c.baseStart, c.baseEnd) : textFor(ch, ch.res);
      ch.start = text.length;
      text += t;
      ch.end = text.length;
      return ch;
    });

    const left = monaco.editor.create(leftHost.current, { ...editorOptions, readOnly: true, model: monaco.editor.createModel(ours.join(""), lang) });
    const centre = monaco.editor.create(centreHost.current, { ...editorOptions, model: monaco.editor.createModel(text, lang) });
    const right = monaco.editor.create(rightHost.current, { ...editorOptions, readOnly: true, model: monaco.editor.createModel(theirs.join(""), lang) });
    eds.current = { left, centre, right };
    const model = centre.getModel()!;

    // Keep chunk offsets in step with the user's own edits.
    const sub = model.onDidChangeContent((e) => {
      if (applying.current) return;
      touched.current = true;
      for (const ch of [...e.changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
        const off = ch.rangeOffset;
        const len = ch.rangeLength;
        const t = ch.text.length;
        const mapStart = (p: number) => (p < off ? p : p === off ? off : p <= off + len ? off + t : p + t - len);
        const mapEnd = (p: number) => (p <= off ? p : p <= off + len ? off + t : p + t - len);
        for (const c of chunks.current) {
          c.start = mapStart(c.start);
          c.end = Math.max(c.start, mapEnd(c.end));
        }
      }
      // Undo / redo of a resolution restores the chunk's state.
      const v = model.getAlternativeVersionId();
      if (e.isUndoing) {
        const top = undo.current[undo.current.length - 1];
        if (top && top.before === v) {
          top.items.forEach((it) => (chunks.current[it.idx].res = it.prev));
          redo.current.push(undo.current.pop()!);
        }
      } else if (e.isRedoing) {
        const top = redo.current[redo.current.length - 1];
        if (top && top.after === v) {
          top.items.forEach((it) => (chunks.current[it.idx].res = it.next));
          undo.current.push(redo.current.pop()!);
        }
      }
      redecorate.current();
      bump();
    });

    // ---- decorations ----
    let decoLeft: string[] = [];
    let decoCentre: string[] = [];
    let decoRight: string[] = [];
    const glyphs = { left: new Map<number, number>(), centre: new Map<number, number>(), right: new Map<number, number>(), leftX: new Map<number, number>(), rightX: new Map<number, number>() };

    const sideDeco = (idx: number, ch: Chunk, s: number, e: number, lines: number, side: "left" | "right"): monaco.editor.IModelDeltaDecoration[] => {
      const unresolved = ch.res === null;
      const kind = ch.kind === ChunkKind.ChunkConflict ? "conflict" : ch.kind === ChunkKind.ChunkBoth ? "both" : "change";
      // A side shows a change only if it differs from base there.
      const changedHere = ch.kind === ChunkKind.ChunkConflict || ch.kind === ChunkKind.ChunkBoth || (side === "left" ? ch.kind === ChunkKind.ChunkOurs : ch.kind === ChunkKind.ChunkTheirs);
      if (!changedHere) return [];
      const cls = `mt-${kind} ${unresolved ? "" : "mt-done"} ${idx === current.current ? "mt-current" : ""}`;
      const first = Math.min(s + 1, Math.max(1, lines));
      const out: monaco.editor.IModelDeltaDecoration[] = [];
      if (e > s) {
        out.push({ range: new monaco.Range(s + 1, 1, e, 1), options: { isWholeLine: true, className: cls } });
      } else {
        out.push({ range: new monaco.Range(first, 1, first, 1), options: { isWholeLine: true, className: `${cls} ${s >= lines ? "mt-empty-after" : "mt-empty"}` } });
      }
      if (unresolved) {
        out.push({
          range: new monaco.Range(first, 1, first, 1),
          options: {
            glyphMarginClassName: side === "left" ? "mt-glyph mt-glyph-left" : "mt-glyph mt-glyph-right",
            glyphMarginHoverMessage: { value: side === "left" ? "Accept left" : "Accept right" },
            linesDecorationsClassName: "mt-glyph-ignore",
          },
        });
        (side === "left" ? glyphs.left : glyphs.right).set(first, idx);
        (side === "left" ? glyphs.leftX : glyphs.rightX).set(first, idx);
      }
      return out;
    };

    const centreLines = (ch: Chunk) => {
      const sp = model.getPositionAt(ch.start);
      if (ch.end <= ch.start) return { first: sp.lineNumber, last: sp.lineNumber - 1 };
      const ep = model.getPositionAt(ch.end);
      return { first: sp.lineNumber, last: ep.column === 1 ? ep.lineNumber - 1 : ep.lineNumber };
    };

    redecorate.current = () => {
      glyphs.left.clear();
      glyphs.right.clear();
      glyphs.centre.clear();
      glyphs.leftX.clear();
      glyphs.rightX.clear();
      const dl: monaco.editor.IModelDeltaDecoration[] = [];
      const dc: monaco.editor.IModelDeltaDecoration[] = [];
      const dr: monaco.editor.IModelDeltaDecoration[] = [];
      const lineCount = model.getLineCount();
      chunks.current.forEach((ch, idx) => {
        if (ch.kind === ChunkKind.ChunkEqual) return;
        dl.push(...sideDeco(idx, ch, ch.c.oursStart, ch.c.oursEnd, ours.length, "left"));
        dr.push(...sideDeco(idx, ch, ch.c.theirsStart, ch.c.theirsEnd, theirs.length, "right"));
        if (ch.res === "ignored") return;
        const { first, last } = centreLines(ch);
        const kind = ch.kind === ChunkKind.ChunkConflict ? "conflict" : ch.kind === ChunkKind.ChunkBoth ? "both" : "change";
        const cls = `mt-${kind} ${ch.res ? "mt-done" : ""} ${idx === current.current ? "mt-current" : ""}`;
        const at = Math.min(first, lineCount);
        if (last >= first) dc.push({ range: new monaco.Range(first, 1, last, 1), options: { isWholeLine: true, className: cls } });
        else dc.push({ range: new monaco.Range(at, 1, at, 1), options: { isWholeLine: true, className: `${cls} ${first > lineCount ? "mt-empty-after" : "mt-empty"}` } });
        if (ch.res === null) {
          dc.push({ range: new monaco.Range(at, 1, at, 1), options: { glyphMarginClassName: "mt-glyph mt-glyph-menu", glyphMarginHoverMessage: { value: "Resolve this change" } } });
          glyphs.centre.set(at, idx);
        }
      });
      decoLeft = left.deltaDecorations(decoLeft, dl);
      decoCentre = centre.deltaDecorations(decoCentre, dc);
      decoRight = right.deltaDecorations(decoRight, dr);
    };
    redecorate.current();

    // ---- clicks in the gutters ----
    const T = monaco.editor.MouseTargetType;
    const onGutter = (ed: monaco.editor.IStandaloneCodeEditor, which: "left" | "centre" | "right") =>
      ed.onMouseDown((e) => {
        const line = e.target.position?.lineNumber;
        if (!line) return;
        if (e.target.type === T.GUTTER_GLYPH_MARGIN) {
          const idx = (which === "left" ? glyphs.left : which === "right" ? glyphs.right : glyphs.centre).get(line);
          if (idx === undefined) return;
          if (which === "left") resolveChunk(idx, "left");
          else if (which === "right") resolveChunk(idx, "right");
          else chunkMenu(idx, e.event.browserEvent);
        } else if (e.target.type === T.GUTTER_LINE_DECORATIONS && which !== "centre") {
          const idx = (which === "left" ? glyphs.leftX : glyphs.rightX).get(line);
          if (idx !== undefined) resolveChunk(idx, "ignored");
        }
      });
    const subs = [onGutter(left, "left"), onGutter(centre, "centre"), onGutter(right, "right")];

    // ---- scroll in step, aligned by chunk ----
    const regionLines = (ch: Chunk) => {
      const { first, last } = centreLines(ch);
      return Math.max(0, last - first + 1);
    };
    const range = (ch: Chunk, side: "left" | "right") => (side === "left" ? [ch.c.oursStart, ch.c.oursEnd] : [ch.c.theirsStart, ch.c.theirsEnd]);
    const centreToSide = (line: number, side: "left" | "right") => {
      const off = model.getOffsetAt({ lineNumber: line, column: 1 });
      const list = chunks.current;
      let ch = list.find((c) => off >= c.start && off < c.end);
      if (!ch) ch = [...list].reverse().find((c) => c.start <= off);
      if (!ch) return line;
      const within = line - model.getPositionAt(ch.start).lineNumber;
      const [s, e] = range(ch, side);
      return s + 1 + Math.min(within, Math.max(0, e - s - 1));
    };
    const sideToCentre = (line: number, side: "left" | "right") => {
      const i = line - 1;
      const list = chunks.current;
      let ch = list.find((c) => {
        const [s, e] = range(c, side);
        return i >= s && i < e;
      });
      if (!ch) ch = [...list].reverse().find((c) => range(c, side)[0] <= i);
      if (!ch) return line;
      const within = i - range(ch, side)[0];
      return model.getPositionAt(ch.start).lineNumber + Math.min(within, Math.max(0, regionLines(ch) - 1));
    };
    let lock: string | null = null;
    let lockTimer = 0;
    const follow = (src: "left" | "centre" | "right", ed: monaco.editor.IStandaloneCodeEditor) =>
      ed.onDidScrollChange((e) => {
        if (!e.scrollTopChanged && !e.scrollLeftChanged) return;
        if (lock && lock !== src) return;
        lock = src;
        window.clearTimeout(lockTimer);
        lockTimer = window.setTimeout(() => (lock = null), 150);
        const st = ed.getScrollTop();
        const line = Math.floor(st / LINE_HEIGHT) + 1;
        const frac = st - (line - 1) * LINE_HEIGHT;
        const sl = ed.getScrollLeft();
        const put = (target: monaco.editor.IStandaloneCodeEditor, l: number) => {
          target.setScrollTop((l - 1) * LINE_HEIGHT + frac);
          target.setScrollLeft(sl);
        };
        if (src === "centre") {
          put(left, centreToSide(line, "left"));
          put(right, centreToSide(line, "right"));
        } else {
          const c = sideToCentre(line, src);
          put(centre, c);
          put(src === "left" ? right : left, centreToSide(c, src === "left" ? "right" : "left"));
        }
      });
    subs.push(follow("left", left), follow("centre", centre), follow("right", right));

    // Start at the first unresolved change.
    const first = chunks.current.findIndex((c) => c.res === null && c.kind !== ChunkKind.ChunkEqual);
    if (first >= 0) goTo(first);
    centre.focus();
    bump();

    return () => {
      sub.dispose();
      subs.forEach((s) => s.dispose());
      window.clearTimeout(lockTimer);
      for (const ed of [left, centre, right]) {
        const m = ed.getModel();
        ed.dispose();
        m?.dispose();
      }
      eds.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- actions ----
  function goTo(idx: number) {
    current.current = idx;
    const e = eds.current;
    const ch = chunks.current[idx];
    if (e && ch) {
      const model = e.centre.getModel()!;
      const line = model.getPositionAt(ch.start).lineNumber;
      e.centre.revealLineInCenter(line);
      e.centre.setPosition({ lineNumber: line, column: 1 });
    }
    redecorate.current();
    bump();
  }

  function unresolved(): number[] {
    return chunks.current.flatMap((c, i) => (c.res === null && c.kind !== ChunkKind.ChunkEqual ? [i] : []));
  }

  function step(dir: 1 | -1) {
    const list = unresolved();
    if (list.length === 0) return;
    const cur = current.current;
    const next = dir > 0 ? (list.find((i) => i > cur) ?? list[0]) : ([...list].reverse().find((i) => i < cur) ?? list[list.length - 1]);
    goTo(next);
  }

  /** Replaces chunks' text in the result as one undo step. */
  function apply(items: { idx: number; res: Resolution }[]) {
    const e = eds.current;
    if (!e || items.length === 0) return;
    const model = e.centre.getModel()!;
    const before = model.getAlternativeVersionId();
    const entry: HistoryEntry = { items: [], before, after: before };
    e.centre.pushUndoStop();
    applying.current = true;
    try {
      for (const { idx, res } of items) {
        const ch = chunks.current[idx];
        const text = res === "ignored" ? null : textFor(ch, res);
        entry.items.push({ idx, prev: ch.res, next: res });
        ch.res = res;
        if (text === null) continue; // ignore keeps whatever is there
        const range = monaco.Range.fromPositions(model.getPositionAt(ch.start), model.getPositionAt(ch.end));
        e.centre.executeEdits("merge", [{ range, text, forceMoveMarkers: true }]);
        const delta = text.length - (ch.end - ch.start);
        ch.end = ch.start + text.length;
        chunks.current.forEach((c, i) => {
          if (i > idx) {
            c.start += delta;
            c.end += delta;
          }
        });
      }
    } finally {
      applying.current = false;
    }
    e.centre.pushUndoStop();
    entry.after = model.getAlternativeVersionId();
    undo.current.push(entry);
    redo.current = [];
    touched.current = true;
  }

  function resolveChunk(idx: number, res: Resolution) {
    const ch = chunks.current[idx];
    if (!ch || ch.kind === ChunkKind.ChunkEqual) return;
    apply([{ idx, res }]);
    // Move on to the next unresolved change.
    const next = unresolved().find((i) => i > idx) ?? unresolved()[0];
    if (next !== undefined) goTo(next);
    else {
      current.current = -1;
      redecorate.current();
      bump();
    }
  }

  function chunkMenu(idx: number, ev: { clientX: number; clientY: number }) {
    const ch = chunks.current[idx];
    const conflict = ch.kind === ChunkKind.ChunkConflict;
    showContextMenu(ev, [
      { label: "Accept Left", onClick: () => resolveChunk(idx, "left") },
      { label: "Accept Right", onClick: () => resolveChunk(idx, "right") },
      conflict && { label: "Accept Left, then Right", onClick: () => resolveChunk(idx, "left-right") },
      conflict && { label: "Accept Right, then Left", onClick: () => resolveChunk(idx, "right-left") },
      { separator: true },
      { label: "Ignore", onClick: () => resolveChunk(idx, "ignored") },
    ]);
  }

  function applyNonConflicting() {
    const items = chunks.current.flatMap((c, idx) =>
      c.res === null && c.kind !== ChunkKind.ChunkEqual && c.kind !== ChunkKind.ChunkConflict ? [{ idx, res: (c.kind === ChunkKind.ChunkTheirs ? "right" : "left") as Resolution }] : [],
    );
    apply(items);
    const next = unresolved()[0];
    if (next !== undefined) goTo(next);
    else {
      redecorate.current();
      bump();
    }
  }

  async function save() {
    const e = eds.current;
    if (!e) return;
    const left = chunks.current.filter((c) => c.res === null && c.kind === ChunkKind.ChunkConflict).length;
    if (left > 0) {
      const ok = await confirm({
        title: "Unresolved Conflicts",
        message: `${left} conflict${left === 1 ? " is" : "s are"} not resolved. Save the result as it is and mark ${input.path} as resolved?`,
        confirmLabel: "Save and Mark Resolved",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await ConflictService.Resolve(root, input.path, e.centre.getValue());
      close(true);
    } catch (err) {
      notifyError("Saving the merge result failed", err);
    } finally {
      setSaving(false);
    }
  }

  async function acceptWhole(side: "left" | "right") {
    if (touched.current && !(await confirm({ title: "Discard Merge Result", message: `Replace the result with the ${side === "left" ? "left" : "right"} version of ${input.path}?`, confirmLabel: side === "left" ? "Accept Left" : "Accept Right", danger: true }))) return;
    setSaving(true);
    try {
      await (side === "left" ? ConflictService.AcceptOurs(root, [input.path]) : ConflictService.AcceptTheirs(root, [input.path]));
      close(true);
    } catch (err) {
      notifyError("Resolving failed", err);
    } finally {
      setSaving(false);
    }
  }

  async function cancel() {
    if (touched.current && !(await confirm({ title: "Close Merge Tool", message: "Discard the changes made to the merge result?", confirmLabel: "Discard", danger: true }))) return;
    close(false);
  }

  const list = chunks.current;
  const conflictsLeft = list.filter((c) => c.res === null && c.kind === ChunkKind.ChunkConflict).length;
  const changesLeft = list.filter((c) => c.res === null && c.kind !== ChunkKind.ChunkEqual && c.kind !== ChunkKind.ChunkConflict).length;
  const cur = list[current.current];
  const curOpen = cur && cur.res === null;

  return (
    <Dialog
      title={`Merge Revisions for ${input.path}`}
      onClose={cancel}
      large
      footer={
        <>
          <button disabled={saving} onClick={() => acceptWhole("left")} title="Resolve the whole file with the left version">
            Accept Left
          </button>
          <button disabled={saving} onClick={() => acceptWhole("right")} title="Resolve the whole file with the right version">
            Accept Right
          </button>
          <span className="spacer" />
          <button onClick={cancel}>Cancel</button>
          <button className="primary" disabled={saving} onClick={save}>
            Apply
          </button>
        </>
      }
    >
      <div
        className="merge-tool"
        onKeyDownCapture={(e) => {
          // F7 / ⇧F7 move between changes, in the editors too.
          if (e.key === "F7") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      >
        <div className="toolbar merge-toolbar">
          <button disabled={changesLeft === 0} onClick={applyNonConflicting} title="Apply every change that doesn't conflict">
            Apply All Non-Conflicting Changes
          </button>
          <label className="toggle small" title="Apply the non-conflicting changes when the merge tool opens">
            <input type="checkbox" checked={autoApply} onChange={(e) => setAutoApply(e.target.checked)} /> Apply automatically
          </label>
          <span className="sep" />
          <button className="icon-btn" title="Previous change (⇧F7)" onClick={() => step(-1)} disabled={conflictsLeft + changesLeft === 0}>
            ↑
          </button>
          <button className="icon-btn" title="Next change (F7)" onClick={() => step(1)} disabled={conflictsLeft + changesLeft === 0}>
            ↓
          </button>
          <span className="sep" />
          <button disabled={!curOpen} onClick={() => resolveChunk(current.current, "left")} title="Take the left side for the current change">
            « Left
          </button>
          <button disabled={!curOpen} onClick={() => resolveChunk(current.current, "right")} title="Take the right side for the current change">
            Right »
          </button>
          <button disabled={!curOpen || cur.kind !== ChunkKind.ChunkConflict} onClick={() => resolveChunk(current.current, "left-right")} title="Take both: left, then right">
            Both
          </button>
          <button disabled={!curOpen} onClick={() => resolveChunk(current.current, "ignored")} title="Keep the result as it is for the current change">
            Ignore
          </button>
          <span className="spacer" />
          <span className={`muted small ${conflictsLeft ? "mt-status-open" : ""}`}>
            {conflictsLeft + changesLeft === 0
              ? "All changes have been processed"
              : [conflictsLeft && `${conflictsLeft} conflict${conflictsLeft === 1 ? "" : "s"}`, changesLeft && `${changesLeft} change${changesLeft === 1 ? "" : "s"}`].filter(Boolean).join(" · ") + " left"}
          </span>
        </div>
        <div className="merge-columns">
          <div className="merge-col">
            <div className="merge-col-title" title={sides.ours}>
              <strong>Yours</strong> <span className="muted">{sides.ours}</span>
            </div>
            <div ref={leftHost} className="merge-editor" />
          </div>
          <div className="merge-col">
            <div className="merge-col-title">
              <strong>Result</strong> <span className="muted">editable</span>
            </div>
            <div ref={centreHost} className="merge-editor" />
          </div>
          <div className="merge-col">
            <div className="merge-col-title" title={sides.theirs}>
              <strong>Theirs</strong> <span className="muted">{sides.theirs}</span>
            </div>
            <div ref={rightHost} className="merge-editor" />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
