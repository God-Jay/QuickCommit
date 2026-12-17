import { useEffect, useMemo, useRef, useState } from "react";
import { Events, Window } from "@wailsio/runtime";
import { ChangesShow } from "../../../bindings/events";
import { WindowService, type ChangesSpec } from "../../../bindings/quickcommit";
import { Status } from "../../../bindings/quickcommit/internal/git/models";
import { hotkeyLabel } from "../../hotkeys";
import { ArrowDown, ArrowUp, CollapseAll, DockWindow, ExpandAll, SeparateWindow } from "../../icons";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState, usePrefersDark } from "../../util";
import { RevisionDiff, type RevisionDiffHandle } from "../RevisionDiff";
import type { Dir } from "../diffNav";
import { COLLAPSE_ALL_KEY, EXPAND_ALL_KEY, FileTree, folderIds, folderIdsOf, treeOrder } from "./FileTree";
import "./log.css";

export type { ChangesSpec };

type Spec = Omit<ChangesSpec, "initial"> & { initial?: string };

// Where changes open: a window of their own (the default) or a dialog in
// the main window. The button in the view's toolbar switches and remembers it.
const SEPARATE_KEY = "qc.changes.separateWindow";
const separateWindow = () => localStorage.getItem(SEPARATE_KEY) !== "false";
const setSeparateWindow = (on: boolean) => localStorage.setItem(SEPARATE_KEY, JSON.stringify(on));

/** Shows the changed files and their diffs, in a separate window or a dialog (the user's choice). */
export function openChanges(spec: Spec) {
  if (separateWindow()) openChangesWindow(spec);
  else openChangesDialog({ ...spec, initial: spec.initial ?? "" });
}

/** A window of its own, with traffic lights, that can be moved, resized and kept open next to the Log. */
function openChangesWindow(spec: Spec) {
  prepared = false; // the backend loads a new spare after using one
  WindowService.OpenChangesWindow({ ...spec, initial: spec.initial ?? "" }).catch((err) => notifyError("Could not open the changes window", err));
}

/**
 * Has a changes window loaded in the background (hidden), so the next
 * "open in a separate window" shows at once instead of loading the app first.
 * With ifPreferred, only when changes open in separate windows.
 */
export function prepareChangesWindow(ifPreferred = false) {
  if (prepared || (ifPreferred && !separateWindow())) return;
  prepared = true;
  WindowService.PrepareChangesWindow().catch(() => (prepared = false));
}
let prepared = false;

/** A large dialog in the main window. */
function openChangesDialog(spec: ChangesSpec) {
  prepareChangesWindow();
  return openDialog((close) => (
    <Dialog title={spec.title} onClose={close} large>
      <Changes
        spec={spec}
        separate={false}
        onSwitch={(path) => {
          setSeparateWindow(true);
          close();
          openChangesWindow({ ...spec, initial: path ?? "" });
        }}
      />
    </Dialog>
  ));
}

// A changes window moved back into the main window (DockChangesWindow).
if (!new URLSearchParams(location.search).get("view")) {
  Events.On(ChangesShow, (ev) => ev.data && openChangesDialog(ev.data));
}

let spareWait: Promise<string> | null = null;

/**
 * The view of a changes window: the files on the left, the selected file's
 * diff on the right. ?view=changes&id=… shows those changes; a spare window
 * (?view=changes&spare=…) loads hidden and waits to be given some.
 */
export function ChangesWindow({ id: givenId, spare, dark }: { id: string; spare: string; dark: boolean }) {
  const [id, setId] = useState(givenId);
  const [spec, setSpec] = useState<ChangesSpec | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (id || !spare) return;
    // One wait per page: effects can run twice (React StrictMode), and a
    // second call must not take the changes the window is given.
    spareWait ??= WindowService.WaitForChanges(spare);
    let alive = true;
    spareWait.then((got) => alive && got && setId(got)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, spare]);
  // Esc closes the window, as it closes the dialog these changes open in otherwise.
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      // A menu or a dialog of the window closes first.
      if (document.querySelector(".context-menu, .dialog-backdrop")) return;
      // Monaco's text input cancels every Esc without handling it; when it does
      // handle one (closing find), it stops it and the key never gets here.
      const inEditor = !!(e.target as HTMLElement | null)?.closest?.(".monaco-editor");
      if (e.defaultPrevented && !inEditor) return;
      e.preventDefault();
      Window.Close().catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    WindowService.ChangesWindowSpec(id)
      .then((s) => (s ? setSpec(s) : setError("These changes are no longer available.")))
      .catch((err) => setError(errorMessage(err)));
  }, [id]);
  if (error) return <div className="lg-empty error-text">{error}</div>;
  if (!spec) return id ? <div className="lg-empty muted">Loading…</div> : null;
  return (
    <div className="lg-changes-window">
      <Changes
        spec={spec}
        dark={dark}
        separate
        onSwitch={(path) => {
          setSeparateWindow(false);
          WindowService.DockChangesWindow(id, path ?? "").catch((err) => notifyError("Could not move to the main window", err));
        }}
      />
    </div>
  );
}

function Changes({
  spec,
  dark: darkProp,
  separate,
  onSwitch,
}: {
  spec: ChangesSpec;
  dark?: boolean;
  /** Shown in a window of its own (else in a dialog of the main window). */
  separate: boolean;
  /** Switch between the separate window and the dialog, keeping the selected file. */
  onSwitch: (path: string | null) => void;
}) {
  const prefersDark = usePrefersDark();
  const dark = darkProp ?? prefersDark;
  const files = spec.files ?? [];
  // Without a file asked for, the first one the tree shows (folders come before files there, unlike in git's list).
  const [path, setPath] = useState<string | null>(() => spec.initial || treeOrder(files)[0]?.path || null);
  const [sideBySide, setSideBySide] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [filesWidth, setFilesWidth] = usePersistentState("qc.changes.filesWidth", 300);
  const file = files.find((f) => f.path === path);
  const diffRef = useRef<RevisionDiffHandle>(null);

  // ↑/↓ past the first or last change go on to the file above or below in the tree.
  const ordered = useMemo(() => treeOrder(files), [files]);
  const adjacent = (dir: Dir) => ordered[ordered.findIndex((f) => f.path === path) + (dir === "next" ? 1 : -1)] ?? null;
  const onNavigateFile = (dir: Dir) => {
    const f = adjacent(dir);
    if (!f) return false;
    const up = folderIdsOf(f.path);
    if (up.some((id) => collapsed.has(id))) setCollapsed(new Set([...collapsed].filter((id) => !up.includes(id))));
    setPath(f.path);
    return true;
  };
  const adjacentFile = (dir: Dir) => {
    const f = adjacent(dir);
    return f ? f.path.slice(f.path.lastIndexOf("/") + 1) : null;
  };
  // F7 while the focus is outside the editor (the editor handles it itself).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "F7" || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    diffRef.current?.goToDiff(e.shiftKey ? "previous" : "next");
  };

  const resize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = filesWidth;
    const move = (ev: MouseEvent) => setFilesWidth(Math.max(160, Math.min(window.innerWidth - 300, start + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div className="lg-changes" onKeyDown={onKeyDown}>
      <div className="lg-changes-files" style={{ width: filesWidth }}>
        <div className="toolbar">
          <span className="lg-pane-title">
            {files.length} file{files.length === 1 ? "" : "s"}
          </span>
          <span className="spacer" />
          <button className="icon-btn" title={`Expand All (${hotkeyLabel(EXPAND_ALL_KEY)})`} onClick={() => setCollapsed(new Set())}>
            <ExpandAll />
          </button>
          <button className="icon-btn" title={`Collapse All (${hotkeyLabel(COLLAPSE_ALL_KEY)})`} onClick={() => setCollapsed(new Set(folderIds(files)))}>
            <CollapseAll />
          </button>
        </div>
        <FileTree
          files={files}
          collapsed={collapsed}
          onCollapsedChange={setCollapsed}
          selected={path}
          onSelect={(f) => setPath(f.path)}
          onOpen={(f) => setPath(f.path)}
        />
      </div>
      <div className="splitter" onMouseDown={resize} />
      <div className="lg-changes-diff">
        <div className="toolbar">
          <button className="icon-btn" title="Previous change (⇧F7)" disabled={!file} onClick={() => diffRef.current?.goToDiff("previous", true)}>
            <ArrowUp />
          </button>
          <button className="icon-btn" title="Next change (F7)" disabled={!file} onClick={() => diffRef.current?.goToDiff("next", true)}>
            <ArrowDown />
          </button>
          <span className="sep" />
          <span className="lg-changes-path" title={file?.path}>
            {file ? (file.oldPath ? `${file.oldPath} → ${file.path}` : file.path) : "No file selected"}
          </span>
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={!sideBySide} onChange={(e) => setSideBySide(!e.target.checked)} />
            Unified
          </label>
          <button className="icon-btn" title={separate ? "Open in Main Window" : "Open in Separate Window"} onClick={() => onSwitch(path)}>
            {separate ? <DockWindow /> : <SeparateWindow />}
          </button>
        </div>
        {file ? (
          <RevisionDiff
            ref={diffRef}
            navigable
            onNavigateFile={onNavigateFile}
            adjacentFile={adjacentFile}
            root={spec.root}
            path={file.path}
            oldPath={file.oldPath || undefined}
            from={file.status === Status.StatusAdded && spec.to !== "WORKTREE" ? "" : spec.from}
            to={file.status === Status.StatusDeleted ? "" : spec.to}
            dark={dark}
            sideBySide={sideBySide}
          />
        ) : (
          <div className="lg-empty muted">Select a file</div>
        )}
      </div>
    </div>
  );
}
