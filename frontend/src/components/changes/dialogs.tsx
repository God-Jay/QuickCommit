import { useEffect, useRef, useState } from "react";
import { Clipboard } from "@wailsio/runtime";
import { ChangesService } from "../../../bindings/quickcommit";
import type { Changelist, Changelists, Shelf } from "../../../bindings/quickcommit/internal/changes/models";
import { Status, type Change } from "../../../bindings/quickcommit/internal/git/models";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { languageFor, monaco } from "../../monaco";
import { RevisionDiff, WORKTREE } from "../RevisionDiff";
import "./changes.css";

const STATUS_WORD: Record<string, string> = {
  modified: "modified",
  added: "added",
  deleted: "deleted",
  renamed: "renamed",
  untracked: "unversioned",
  conflict: "conflict",
};

function FileList({ changes, note }: { changes: Change[]; note?: (c: Change) => string | null }) {
  return (
    <div className="qc-file-list">
      {changes.slice(0, 200).map((c) => (
        <div key={c.path} className="qc-file" title={c.path}>
          <span className={`st-${c.status}`}>{c.origPath ? `${c.origPath} → ${c.path}` : c.path}</span>
          <span className="muted">{note?.(c) ?? STATUS_WORD[c.status] ?? c.status}</span>
        </div>
      ))}
      {changes.length > 200 && <div className="qc-file muted">…and {changes.length - 200} more</div>}
    </div>
  );
}

// ---- rollback ----------------------------------------------------------------

/** Confirms a rollback of whole files. Resolves with the options, or null when cancelled. */
export async function confirmRollback(changes: Change[]): Promise<{ deleteAdded: boolean } | null> {
  const r = await openDialog<{ deleteAdded: boolean }>((close) => <RollbackDialog changes={changes} close={close} />);
  return r ?? null;
}

function RollbackDialog({ changes, close }: { changes: Change[]; close: (v?: { deleteAdded: boolean }) => void }) {
  const [deleteAdded, setDeleteAdded] = useState(false);
  const hasAdded = changes.some((c) => c.status === Status.StatusAdded);
  const untracked = changes.filter((c) => c.status === Status.StatusUntracked).length;
  const note = (c: Change) => {
    switch (c.status) {
      case Status.StatusUntracked:
        return "will be deleted";
      case Status.StatusAdded:
        return deleteAdded ? "will be deleted" : "removed from git, file kept";
      case Status.StatusDeleted:
        return "will be restored";
      case Status.StatusRenamed:
        return "moved back";
      default:
        return "changes discarded";
    }
  };
  return (
    <Dialog
      title="Rollback Changes"
      onClose={() => close(undefined)}
      width={560}
      footer={
        <>
          <button onClick={() => close(undefined)}>Cancel</button>
          <button className="primary danger" data-autofocus onClick={() => close({ deleteAdded })}>
            Rollback
          </button>
        </>
      }
    >
      <p className="dialog-message">
        Roll back {changes.length === 1 ? "this file" : `these ${changes.length} files`} to HEAD? Local changes are lost
        {untracked > 0 ? `, and ${untracked === 1 ? "an unversioned file is" : `${untracked} unversioned files are`} deleted` : ""}.
      </p>
      <FileList changes={changes} note={note} />
      {hasAdded && (
        <label className="toggle">
          <input type="checkbox" checked={deleteAdded} onChange={(e) => setDeleteAdded(e.target.checked)} />
          Delete local copies of added files
        </label>
      )}
    </Dialog>
  );
}

// ---- changelists ---------------------------------------------------------------

export interface ChangelistForm {
  name: string;
  comment: string;
  active: boolean;
}

/** New or edit changelist. */
export async function changelistDialog(o: { title: string; initial?: Partial<ChangelistForm>; lists: Changelist[]; editingId?: string; confirmLabel?: string }): Promise<ChangelistForm | null> {
  const r = await openDialog<ChangelistForm>((close) => <ChangelistDialog o={o} close={close} />);
  return r ?? null;
}

function nameError(name: string, lists: Changelist[], except?: string): string | null {
  const n = name.trim();
  if (!n) return "Enter a name";
  if (n.toLowerCase() === "unversioned files") return "That name is reserved";
  if (lists.some((l) => l.id !== except && l.name.toLowerCase() === n.toLowerCase())) return "A changelist with this name already exists";
  return null;
}

function ChangelistDialog({ o, close }: { o: Parameters<typeof changelistDialog>[0]; close: (v?: ChangelistForm) => void }) {
  const [name, setName] = useState(o.initial?.name ?? "");
  const [comment, setComment] = useState(o.initial?.comment ?? "");
  const [active, setActive] = useState(o.initial?.active ?? false);
  const error = nameError(name, o.lists, o.editingId);
  const submit = () => !error && close({ name: name.trim(), comment, active });
  return (
    <Dialog
      title={o.title}
      onClose={() => close(undefined)}
      footer={
        <>
          <button onClick={() => close(undefined)}>Cancel</button>
          <button className="primary" disabled={!!error} onClick={submit}>
            {o.confirmLabel ?? "OK"}
          </button>
        </>
      }
    >
      <label className="field">
        <span>Name</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()} />
      </label>
      <label className="field" style={{ marginTop: 10 }}>
        <span>Comment</span>
        <textarea className="input" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      <label className="toggle" style={{ marginTop: 10 }}>
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        Set active (new changes go to this changelist)
      </label>
      {error && name !== (o.initial?.name ?? "") && <p className="error-text small">{error}</p>}
    </Dialog>
  );
}

/** Target of "Move to Another Changelist": an existing list, or a new one. */
export type MoveTarget = { id: string } | { create: ChangelistForm };

export async function moveDialog(state: Changelists, count: number, currentId?: string): Promise<MoveTarget | null> {
  const r = await openDialog<MoveTarget>((close) => <MoveDialog state={state} count={count} currentId={currentId} close={close} />);
  return r ?? null;
}

function MoveDialog({ state, count, currentId, close }: { state: Changelists; count: number; currentId?: string; close: (v?: MoveTarget) => void }) {
  const lists = state.lists ?? [];
  const others = lists.filter((l) => l.id !== currentId);
  const [target, setTarget] = useState<string>(others[0]?.id ?? "__new");
  const [name, setName] = useState("");
  const [active, setActive] = useState(false);
  const creating = target === "__new";
  const error = creating ? nameError(name, lists) : null;
  const submit = () => {
    if (error) return;
    close(creating ? { create: { name: name.trim(), comment: "", active } } : { id: target });
  };
  return (
    <Dialog
      title="Move to Another Changelist"
      onClose={() => close(undefined)}
      footer={
        <>
          <button onClick={() => close(undefined)}>Cancel</button>
          <button className="primary" disabled={!!error} onClick={submit}>
            Move
          </button>
        </>
      }
    >
      <p className="dialog-message">
        Move {count === 1 ? "1 file" : `${count} files`} to:
      </p>
      <label className="field">
        <span>Changelist</span>
        <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
          {others.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
              {l.id === state.active ? " (active)" : ""}
            </option>
          ))}
          <option value="__new">New changelist…</option>
        </select>
      </label>
      {creating && (
        <>
          <label className="field" style={{ marginTop: 10 }}>
            <span>Name</span>
            <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()} />
          </label>
          <label className="toggle" style={{ marginTop: 10 }}>
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Set active
          </label>
          {error && name !== "" && <p className="error-text small">{error}</p>}
        </>
      )}
    </Dialog>
  );
}

// ---- patches -------------------------------------------------------------------

/** Shows a patch with Copy and Save buttons. */
export function showPatchDialog(root: string, patch: string, name = "changes.patch") {
  return openDialog((close) => (
    <Dialog
      title="Create Patch"
      onClose={() => close()}
      width={760}
      footer={
        <>
          <button onClick={() => close()}>Close</button>
          <button
            onClick={async () => {
              try {
                await Clipboard.SetText(patch);
                notify({ kind: "success", title: "Patch copied to the clipboard" });
                close();
              } catch (err) {
                notifyError("Could not copy the patch", err);
              }
            }}
          >
            Copy to Clipboard
          </button>
          <button
            className="primary"
            onClick={async () => {
              try {
                const file = await ChangesService.SavePatch(root, patch, name);
                if (file) {
                  notify({ kind: "success", title: "Patch saved", message: file });
                  close();
                }
              } catch (err) {
                notifyError("Could not save the patch", err);
              }
            }}
          >
            Save…
          </button>
        </>
      }
    >
      <pre className="qc-patch-preview">{patch.length > 400_000 ? patch.slice(0, 400_000) + "\n… (preview truncated)" : patch}</pre>
    </Dialog>
  ));
}

// ---- diff ----------------------------------------------------------------------

/** Full-window diff of one changed file: HEAD against the working tree. */
export function showDiffDialog(root: string, change: Change, dark: boolean) {
  const from = change.status === Status.StatusAdded || change.status === Status.StatusUntracked ? "" : "HEAD";
  const to = change.status === Status.StatusDeleted ? "" : WORKTREE;
  return openDialog((close) => (
    <Dialog title={change.origPath ? `${change.origPath} → ${change.path}` : change.path} onClose={() => close()} large>
      <div className="qc-dialog-diff">
        <RevisionDiff root={root} path={change.path} oldPath={change.origPath} from={from} to={to} dark={dark} />
      </div>
    </Dialog>
  ));
}

/** A read-only Monaco diff of two strings. */
export function ContentDiff({ path, original, modified, dark }: { path: string; original: string; modified: string; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  useEffect(() => {
    if (!host.current) return;
    const e = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
      renderMarginRevertIcon: false,
      useInlineViewWhenSpaceIsLimited: false,
    });
    editor.current = e;
    return () => {
      const m = e.getModel();
      e.dispose();
      m?.original.dispose();
      m?.modified.dispose();
    };
  }, []);
  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);
  useEffect(() => {
    const e = editor.current;
    if (!e) return;
    const lang = languageFor(path);
    const prev = e.getModel();
    e.setModel({ original: monaco.editor.createModel(original, lang), modified: monaco.editor.createModel(modified, lang) });
    prev?.original.dispose();
    prev?.modified.dispose();
  }, [path, original, modified]);
  return (
    <div className="qc-content-diff">
      <div ref={host} className="diff-editor" />
    </div>
  );
}

// ---- unshelve ------------------------------------------------------------------

export interface UnshelveChoice {
  paths: string[];
  changelist: string;
}

export async function unshelveDialog(shelf: Shelf, lists: Changelists | null, preselect?: string[]): Promise<UnshelveChoice | null> {
  const r = await openDialog<UnshelveChoice>((close) => <UnshelveDialog shelf={shelf} lists={lists} preselect={preselect} close={close} />);
  return r ?? null;
}

function UnshelveDialog({ shelf, lists, preselect, close }: { shelf: Shelf; lists: Changelists | null; preselect?: string[]; close: (v?: UnshelveChoice) => void }) {
  const files = shelf.files ?? [];
  const [picked, setPicked] = useState<Set<string>>(() => new Set(preselect && preselect.length > 0 ? preselect : files.map((f) => f.path)));
  const [target, setTarget] = useState(lists?.active ?? "");
  const toggle = (p: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  return (
    <Dialog
      title="Unshelve Changes"
      onClose={() => close(undefined)}
      width={560}
      footer={
        <>
          <button onClick={() => close(undefined)}>Cancel</button>
          <button className="primary" disabled={picked.size === 0} onClick={() => close({ paths: files.filter((f) => picked.has(f.path)).map((f) => f.path), changelist: target })}>
            Unshelve
          </button>
        </>
      }
    >
      <p className="dialog-message">{shelf.name}</p>
      <div className="qc-file-list">
        {files.map((f) => (
          <label key={f.path} className="qc-file">
            <input type="checkbox" checked={picked.has(f.path)} onChange={() => toggle(f.path)} />
            <span className={`st-${f.status}`}>{f.path}</span>
            <span className="muted">{STATUS_WORD[f.status] ?? f.status}</span>
          </label>
        ))}
      </div>
      {lists && (lists.lists?.length ?? 0) > 1 && (
        <label className="field">
          <span>Into changelist</span>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            {(lists.lists ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.id === lists.active ? " (active)" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}

