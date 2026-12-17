import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import type { Change } from "../../../bindings/quickcommit/internal/git/models";
import { ArrowLeft, ArrowRight } from "../../icons";
import { Dialog } from "../../ui/Dialog";
import { isMac } from "../../util";
import { DiffView, type DiffViewHandle } from "../DiffView";
import { FileIcon } from "../FileTypeIcon";
import { fuzzyFilter } from "../files/fuzzy";
import { listKeyNav, VirtualList, type VirtualListHandle } from "../files/VirtualList";
import "../files/files.css";
import "./changes.css";

const KEY = isMac ? { previous: "⌥←", next: "⌥→" } : { previous: "Alt+←", next: "Alt+→" };

interface Props {
  root: string;
  /** The changed files the window steps through, in the order of the changes tree. */
  files: Change[];
  start: number;
  dark: boolean;
  /** The window moved to another file. */
  onSelect?: (change: Change) => void;
  onClose: () => void;
}

/**
 * The diff window of a changed file, as GoLand's: it opens at the first
 * change; ↑/↓ (F7) step through the changes, ←/→ (⌥←/⌥→) through the files,
 * and "n/m files" picks one by name.
 */
export function DiffDialog({ root, files, start, dark, onSelect, onClose }: Props) {
  const [index, setIndex] = useState(start);
  const diffRef = useRef<DiffViewHandle>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const change = files[index];

  const goTo = (i: number) => {
    if (i < 0 || i >= files.length) return false;
    if (i !== index) {
      setIndex(i);
      onSelect?.(files[i]);
    }
    return true;
  };
  const step = (dir: "next" | "previous") => goTo(dir === "next" ? index + 1 : index - 1);
  const adjacentFile = (dir: "next" | "previous") => {
    const f = files[dir === "next" ? index + 1 : index - 1];
    return f ? f.path.slice(f.path.lastIndexOf("/") + 1) : null;
  };

  // Keys while the focus is outside the editor (the editor handles them itself).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "F7" && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      diffRef.current?.goToDiff(e.shiftKey ? "previous" : "next");
    } else if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      e.preventDefault();
      step(e.key === "ArrowLeft" ? "previous" : "next");
    }
  };

  const nav =
    files.length > 1 ? (
      <span className="qc-file-nav">
        <button className="icon-btn" title={`Previous file (${KEY.previous})`} disabled={index <= 0} onClick={() => step("previous")}>
          <ArrowLeft />
        </button>
        <FilePickerButton
          files={files}
          index={index}
          onPick={(i) => {
            goTo(i);
            // The picker had the focus: hand it to the window, the editor takes it once the file is shown.
            bodyRef.current?.focus();
          }}
        />
        <button className="icon-btn" title={`Next file (${KEY.next})`} disabled={index >= files.length - 1} onClick={() => step("next")}>
          <ArrowRight />
        </button>
      </span>
    ) : undefined;

  return (
    <Dialog title={change.origPath ? `${change.origPath} → ${change.path}` : change.path} onClose={onClose} large>
      {/* Focused first by the dialog, so Esc and the keys work before the editor has the focus. */}
      <div ref={bodyRef} className="qc-dialog-diff qc-diff-window" tabIndex={-1} data-autofocus onKeyDown={onKeyDown}>
        <DiffView ref={diffRef} root={root} change={change} version={0} dark={dark} onNavigateFile={step} adjacentFile={adjacentFile} fileKeys toolbarExtra={nav} autoFocus />
      </div>
    </Dialog>
  );
}

const ROW = 26;

/** "n/m files": opens a list of the files, filtered by what is typed. */
function FilePickerButton({ files, index, onPick }: { files: Change[]; index: number; onPick: (i: number) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchor}
        className={`link qc-file-nav-count ${open ? "active" : ""}`}
        title="Quickly navigate to a changed file by name"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {index + 1}/{files.length} files
      </button>
      {open && (
        <FilePicker
          files={files}
          current={index}
          anchor={anchor}
          onPick={(i) => {
            setOpen(false);
            onPick(i);
          }}
          onCancel={() => {
            setOpen(false);
            anchor.current?.focus();
          }}
        />
      )}
    </>
  );
}

function FilePicker({
  files,
  current,
  anchor,
  onPick,
  onCancel,
}: {
  files: Change[];
  current: number;
  anchor: React.RefObject<HTMLButtonElement>;
  onPick: (i: number) => void;
  onCancel: () => void;
}) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(current);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<VirtualListHandle>(null);

  const indexOf = useMemo(() => new Map(files.map((f, i) => [f.path, i])), [files]);
  const query = q.trim();
  // Indexes into files: all of them in order, or the best matches first.
  const shown = useMemo(
    () =>
      query
        ? fuzzyFilter(
            query,
            files.map((f) => f.path),
            500,
          ).map((m) => indexOf.get(m.path)!)
        : files.map((_, i) => i),
    [query, files, indexOf],
  );

  useLayoutEffect(() => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const w = panel.current?.offsetWidth ?? 460;
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top: r.bottom + 4 });
  }, [anchor]);

  // Typing starts at the best match; clearing the query goes back to the open file.
  useEffect(() => {
    const i = query ? 0 : current;
    setSel(i);
    list.current?.scrollToIndex(i, !query);
  }, [query, current]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) onCancel();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [anchor, onCancel]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      // Only the list closes, not the diff window.
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[sel] !== undefined) onPick(shown[sel]);
    } else {
      const n = listKeyNav(e, sel, shown.length);
      if (n !== null) {
        setSel(n);
        list.current?.scrollToIndex(n);
      }
    }
  };

  const height = Math.max(1, Math.min(shown.length, 14)) * ROW;
  return (
    <div ref={panel} className="qc-file-picker" style={{ left: pos.left, top: pos.top }} role="dialog" aria-label="Go to changed file">
      <input
        className="input"
        autoFocus
        value={q}
        placeholder="Type a file name"
        spellCheck={false}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="qc-file-picker-list" style={{ height }}>
        {shown.length === 0 ? (
          <div className="muted small qc-file-picker-empty">Nothing found</div>
        ) : (
          <VirtualList
            ref={list}
            tabIndex={-1}
            role="listbox"
            ariaLabel="Changed files"
            count={shown.length}
            rowHeight={ROW}
            renderRow={(i, style) => {
              const f = files[shown[i]];
              const slash = f.path.lastIndexOf("/");
              return (
                <div
                  key={f.path}
                  style={style}
                  role="option"
                  aria-selected={i === sel}
                  className={`hf-row ${i === sel ? "selected" : ""} ${shown[i] === current ? "qc-current" : ""}`}
                  title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                  onMouseDown={(e) => {
                    // Keep the focus in the input.
                    e.preventDefault();
                    setSel(i);
                  }}
                  onClick={() => onPick(shown[i])}
                >
                  <span className="icon">
                    <FileIcon path={f.path} />
                  </span>
                  <span className={`hf-name st-${f.status}`}>{f.path.slice(slash + 1)}</span>
                  <span className="hf-dir muted">{slash > 0 ? f.path.slice(0, slash) : ""}</span>
                </div>
              );
            }}
          />
        )}
      </div>
    </div>
  );
}
