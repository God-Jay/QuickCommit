import { useState } from "react";
import { Status, type CommitFileChange } from "../../../bindings/quickcommit/internal/git/models";
import { Dialog, openDialog } from "../../ui/Dialog";
import { RevisionDiff } from "../RevisionDiff";
import { FileTree } from "./FileTree";

export interface ChangesSpec {
  root: string;
  title: string;
  files: CommitFileChange[];
  /** Left revision ("" = empty: a root commit). */
  from: string;
  /** Right revision, or WORKTREE. */
  to: string;
  dark: boolean;
  initial?: string;
}

/** A large dialog with the changed files on the left and the selected file's diff on the right. */
export function openChangesDialog(spec: ChangesSpec) {
  return openDialog((close) => <ChangesDialog spec={spec} close={close} />);
}

function ChangesDialog({ spec, close }: { spec: ChangesSpec; close: () => void }) {
  const [path, setPath] = useState<string | null>(spec.initial ?? spec.files[0]?.path ?? null);
  const [sideBySide, setSideBySide] = useState(true);
  const file = spec.files.find((f) => f.path === path);
  return (
    <Dialog title={spec.title} onClose={close} large>
      <div className="lg-changes">
        <div className="lg-changes-files">
          <FileTree files={spec.files} selected={path} onSelect={(f) => setPath(f.path)} onOpen={(f) => setPath(f.path)} />
        </div>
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
              dark={spec.dark}
              sideBySide={sideBySide}
            />
          ) : (
            <div className="lg-empty muted">Select a file</div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
