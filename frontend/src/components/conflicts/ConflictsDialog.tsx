import { useCallback, useEffect, useState } from "react";
import { ConflictService, type ConflictList } from "../../../bindings/quickcommit";
import { ConflictKind, type Conflict } from "../../../bindings/quickcommit/internal/git/models";
import { useRepoChanged } from "../../api";
import { baseName, STATE_LABEL } from "../../format";
import { Dialog, openDialog } from "../../ui/Dialog";
import { showContextMenu } from "../../ui/ContextMenu";
import { notifyError } from "../../ui/toast";
import { errorMessage } from "../../util";
import { openMergeTool } from "./MergeTool";
import { continueOperation, OP_NAME } from "./operation";
import "./conflicts.css";

/** What each side did to the file, for the Yours / Theirs columns. */
function sideLabel(c: Conflict, side: "ours" | "theirs"): string {
  const has = side === "ours" ? c.hasOurs : c.hasTheirs;
  if (!has) return c.hasBase ? "Deleted" : "—";
  return c.hasBase ? "Modified" : "Added";
}

const KIND_LABEL: Record<string, string> = {
  [ConflictKind.ConflictBothModified]: "Both modified",
  [ConflictKind.ConflictBothAdded]: "Both added",
  [ConflictKind.ConflictDeletedByUs]: "Deleted by you",
  [ConflictKind.ConflictDeletedByThem]: "Deleted by them",
  [ConflictKind.ConflictAddedByUs]: "Added by you",
  [ConflictKind.ConflictAddedByThem]: "Added by them",
  [ConflictKind.ConflictBothDeleted]: "Both deleted",
};

const canMerge = (c: Conflict) => c.hasOurs && c.hasTheirs;

/** Opens the list of conflicted files with Accept Yours / Accept Theirs / Merge…. */
export function openConflicts(root: string) {
  return openDialog((close) => <ConflictsDialog root={root} close={() => close()} />);
}

function ConflictsDialog({ root, close }: { root: string; close: () => void }) {
  const [data, setData] = useState<ConflictList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await ConflictService.List(root);
      setData(d);
      setError(null);
      const paths = new Set((d?.files ?? []).map((f) => f.path));
      setSelected((sel) => {
        const kept = sel.filter((p) => paths.has(p));
        return kept.length > 0 ? kept : d?.files?.[0] ? [d.files[0].path] : [];
      });
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root]);

  useEffect(() => {
    load();
  }, [load]);
  useRepoChanged(root, load);

  const files = data?.files ?? [];
  const sel = files.filter((f) => selected.includes(f.path));
  const sides = data?.sides;

  const run = async (title: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notifyError(title, err);
    } finally {
      setBusy(false);
      load();
    }
  };
  const acceptOurs = (paths: string[]) => run("Accept Yours failed", () => ConflictService.AcceptOurs(root, paths));
  const acceptTheirs = (paths: string[]) => run("Accept Theirs failed", () => ConflictService.AcceptTheirs(root, paths));
  const merge = async (c: Conflict) => {
    if (!canMerge(c)) return;
    await openMergeTool(root, c.path, { ours: sides?.ours ?? "", theirs: sides?.theirs ?? "" });
    load();
  };

  const onRowClick = (e: React.MouseEvent, path: string) => {
    if (e.metaKey || e.ctrlKey) setSelected((s) => (s.includes(path) ? s.filter((p) => p !== path) : [...s, path]));
    else if (e.shiftKey && selected.length > 0) {
      const a = files.findIndex((f) => f.path === selected[selected.length - 1]);
      const b = files.findIndex((f) => f.path === path);
      const [from, to] = a < b ? [a, b] : [b, a];
      setSelected(files.slice(from, to + 1).map((f) => f.path));
    } else setSelected([path]);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (files.length === 0) return;
    const i = files.findIndex((f) => f.path === selected[selected.length - 1]);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = Math.max(0, Math.min(files.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
      setSelected([files[n].path]);
    } else if (e.key === "Enter" && sel.length === 1 && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      merge(sel[0]);
    }
  };

  const state = sides?.state ?? "";
  const done = data !== null && files.length === 0;

  return (
    <Dialog
      title="Conflicts"
      onClose={close}
      width={760}
      footer={
        done && state ? (
          <>
            <button onClick={close}>Close</button>
            <button
              className="primary"
              onClick={async () => {
                close();
                await continueOperation(root, state);
              }}
            >
              Continue {OP_NAME[state] ?? ""}
            </button>
          </>
        ) : (
          <button onClick={close}>Close</button>
        )
      }
    >
      {error && <p className="error-text">{error}</p>}
      {sides && state && (
        <p className="muted small conflicts-note">
          {STATE_LABEL[state] ?? state} in progress. Yours: <strong>{sides.ours}</strong> · Theirs: <strong>{sides.theirs}</strong>
          {state === "rebasing" && " (during a rebase, yours is the branch being rebased onto)"}
        </p>
      )}
      {done ? (
        <div className="conflicts-done">All conflicts are resolved.{state ? " You can continue now." : ""}</div>
      ) : (
        <div className="conflicts-layout">
          <div className="conflicts-table" role="grid" tabIndex={0} onKeyDown={onKeyDown} aria-label="Conflicted files">
            <div className="conflicts-row conflicts-head" role="row">
              <span>Name</span>
              <span>Yours</span>
              <span>Theirs</span>
            </div>
            {data === null && <div className="muted small conflicts-row">Loading…</div>}
            {files.map((f) => (
              <div
                key={f.path}
                role="row"
                aria-selected={selected.includes(f.path)}
                className={`conflicts-row ${selected.includes(f.path) ? "selected" : ""}`}
                title={`${f.path} — ${KIND_LABEL[f.kind] ?? f.kind}`}
                onMouseDown={(e) => onRowClick(e, f.path)}
                onDoubleClick={() => merge(f)}
                onContextMenu={(e) => {
                  if (!selected.includes(f.path)) setSelected([f.path]);
                  const paths = selected.includes(f.path) ? selected : [f.path];
                  showContextMenu(e, [
                    { label: "Accept Yours", onClick: () => acceptOurs(paths) },
                    { label: "Accept Theirs", onClick: () => acceptTheirs(paths) },
                    { label: "Merge…", disabled: paths.length !== 1 || !canMerge(f), onClick: () => merge(f) },
                  ]);
                }}
              >
                <span className="conflicts-name">
                  <span className="st-conflict">{baseName(f.path)}</span>
                  <span className="muted small"> {f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
                </span>
                <span className="muted">{sideLabel(f, "ours")}</span>
                <span className="muted">{sideLabel(f, "theirs")}</span>
              </div>
            ))}
          </div>
          <div className="conflicts-buttons">
            <button disabled={busy || sel.length === 0} onClick={() => acceptOurs(sel.map((f) => f.path))}>
              Accept Yours
            </button>
            <button disabled={busy || sel.length === 0} onClick={() => acceptTheirs(sel.map((f) => f.path))}>
              Accept Theirs
            </button>
            <button className="primary" disabled={busy || sel.length !== 1 || !canMerge(sel[0])} onClick={() => merge(sel[0])}>
              Merge…
            </button>
            {sel.length === 1 && !canMerge(sel[0]) && <p className="muted small">{KIND_LABEL[sel[0].kind]}: accept one side.</p>}
          </div>
        </div>
      )}
    </Dialog>
  );
}
