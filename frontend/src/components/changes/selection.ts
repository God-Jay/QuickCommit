import type { FileHunks, FileSelection, Hunk } from "../../../bindings/quickcommit/internal/git/models";
import type { CheckState } from "../../tree";

/**
 * Which lines of a partially included file go into the commit: for each
 * hunk id, the indexes of its included lines. Only valid for the diff with
 * this hash; a hunk missing from `hunks` is excluded.
 */
export interface PartialSel {
  hash: string;
  hunks: Record<string, number[]>;
}

/** What the commit takes of one file. */
export type Inclusion = "all" | "none" | PartialSel;

const allIndexes = (h: Hunk) => h.lines?.map((_, i) => i) ?? [];

function base(fh: FileHunks, inc: Inclusion): PartialSel {
  if (inc === "all") return { hash: fh.hash, hunks: Object.fromEntries((fh.hunks ?? []).map((h) => [h.id, allIndexes(h)])) };
  if (inc === "none") return { hash: fh.hash, hunks: {} };
  return { hash: inc.hash, hunks: { ...inc.hunks } };
}

/** Collapses a selection to "all" / "none" when it covers every line or none. */
export function normalize(fh: FileHunks, sel: PartialSel): Inclusion {
  let total = 0;
  let picked = 0;
  for (const h of fh.hunks ?? []) {
    total += h.lines?.length ?? 0;
    picked += sel.hunks[h.id]?.length ?? 0;
  }
  if (picked === 0) return "none";
  if (picked === total) return "all";
  return sel;
}

export function hunkState(h: Hunk, inc: Inclusion): CheckState {
  if (inc === "all") return "checked";
  if (inc === "none") return "unchecked";
  const n = inc.hunks[h.id]?.length ?? 0;
  return n === 0 ? "unchecked" : n === (h.lines?.length ?? 0) ? "checked" : "mixed";
}

export function lineIncluded(h: Hunk, index: number, inc: Inclusion): boolean {
  if (inc === "all") return true;
  if (inc === "none") return false;
  return inc.hunks[h.id]?.includes(index) ?? false;
}

export function setHunk(fh: FileHunks, inc: Inclusion, h: Hunk, on: boolean): Inclusion {
  const sel = base(fh, inc);
  if (on) sel.hunks[h.id] = allIndexes(h);
  else delete sel.hunks[h.id];
  return normalize(fh, sel);
}

/** Includes or excludes some lines, given as [hunk, line index] pairs. */
export function setLines(fh: FileHunks, inc: Inclusion, lines: [Hunk, number][], on: boolean): Inclusion {
  const sel = base(fh, inc);
  for (const [h, i] of lines) {
    const cur = new Set(sel.hunks[h.id] ?? []);
    if (on) cur.add(i);
    else cur.delete(i);
    if (cur.size === 0) delete sel.hunks[h.id];
    else sel.hunks[h.id] = [...cur].sort((a, b) => a - b);
  }
  return normalize(fh, sel);
}

/** The backend form of a partial selection. */
export function toFileSelection(path: string, sel: PartialSel, fh?: FileHunks | null): FileSelection {
  const hunks = Object.entries(sel.hunks)
    .filter(([, lines]) => lines.length > 0)
    .map(([id, lines]) => {
      const h = fh?.hunks?.find((x) => x.id === id);
      const all = !!h && lines.length === (h.lines?.length ?? 0);
      return { id, all, lines: all ? [] : lines };
    });
  return { path, hash: sel.hash, hunks };
}

/** A selection of whole hunks, for rollback. */
export function hunksSelection(fh: FileHunks, hunks: Hunk[]): FileSelection {
  return { path: fh.path, hash: fh.hash, hunks: hunks.map((h) => ({ id: h.id, all: true, lines: [] })) };
}

/** A selection of single lines, for rollback. */
export function linesSelection(fh: FileHunks, lines: [Hunk, number][]): FileSelection {
  const by = new Map<string, number[]>();
  for (const [h, i] of lines) by.set(h.id, [...(by.get(h.id) ?? []), i]);
  return { path: fh.path, hash: fh.hash, hunks: [...by].map(([id, l]) => ({ id, all: false, lines: l.sort((a, b) => a - b) })) };
}

/** First working-tree line of a hunk, where its checkbox and buttons sit. */
export function hunkAnchor(h: Hunk): number {
  const added = h.lines?.find((l) => l.kind === "+");
  if (added) return added.newLine;
  return Math.max(1, h.newStart);
}

/**
 * Line of a hunk in the HEAD version, where its rollback arrow sits in the
 * side-by-side view: the first removed line, or the line the additions follow.
 */
export function hunkOldAnchor(h: Hunk): number {
  const removed = h.lines?.find((l) => l.kind === "-");
  if (removed) return removed.oldLine;
  return Math.max(1, h.oldStart);
}

/** Human description of where a hunk is: "lines 12–14". */
export function hunkRange(h: Hunk): string {
  const start = h.newLines > 0 ? h.newStart : h.oldStart;
  const n = h.newLines > 0 ? h.newLines : h.oldLines;
  return n <= 1 ? `line ${start}` : `lines ${start}–${start + n - 1}`;
}
