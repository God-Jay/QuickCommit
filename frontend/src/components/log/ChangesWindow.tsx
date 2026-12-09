import { useEffect, useState } from "react";
import { WindowService, type ChangesSpec } from "../../../bindings/quickcommit";
import { Status } from "../../../bindings/quickcommit/internal/git/models";
import { hotkeyLabel } from "../../hotkeys";
import { CollapseAll, ExpandAll } from "../../icons";
import { notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { RevisionDiff } from "../RevisionDiff";
import { COLLAPSE_ALL_KEY, EXPAND_ALL_KEY, FileTree, folderIds } from "./FileTree";
import "./log.css";

export type { ChangesSpec };

/**
 * Shows the changed files and their diffs in a window of its own, with
 * traffic lights, that can be moved, resized and kept open next to the Log.
 */
export function openChangesWindow(spec: Omit<ChangesSpec, "initial"> & { initial?: string }) {
  WindowService.OpenChangesWindow({ ...spec, initial: spec.initial ?? "" }).catch((err) => notifyError("Could not open the changes window", err));
}

/** The view of a changes window (?view=changes&id=…): the files on the left, the selected file's diff on the right. */
export function ChangesWindow({ id, dark }: { id: string; dark: boolean }) {
  const [spec, setSpec] = useState<ChangesSpec | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    WindowService.ChangesWindowSpec(id)
      .then((s) => (s ? setSpec(s) : setError("These changes are no longer available.")))
      .catch((err) => setError(errorMessage(err)));
  }, [id]);
  if (error) return <div className="lg-empty error-text">{error}</div>;
  if (!spec) return <div className="lg-empty muted">Loading…</div>;
  return <Changes spec={spec} dark={dark} />;
}

function Changes({ spec, dark }: { spec: ChangesSpec; dark: boolean }) {
  const files = spec.files ?? [];
  const [path, setPath] = useState<string | null>(spec.initial || files[0]?.path || null);
  const [sideBySide, setSideBySide] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [filesWidth, setFilesWidth] = usePersistentState("qc.changes.filesWidth", 300);
  const file = files.find((f) => f.path === path);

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
    <div className="lg-changes lg-changes-window">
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
          <span className="lg-changes-path" title={file?.path}>
            {file ? (file.oldPath ? `${file.oldPath} → ${file.path}` : file.path) : "No file selected"}
          </span>
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={!sideBySide} onChange={(e) => setSideBySide(!e.target.checked)} />
            Unified
          </label>
        </div>
        {file ? (
          <RevisionDiff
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
