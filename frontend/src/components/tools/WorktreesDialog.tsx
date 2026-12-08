import { useCallback, useEffect, useState } from "react";
import { GitService, ProjectService, ToolsService } from "../../../bindings/quickcommit";
import type { BranchRef, WorktreeInfo } from "../../../bindings/quickcommit/internal/git/models";
import { runAction } from "../../actions";
import { shortPath } from "../../format";
import { confirm } from "../../ui/confirm";
import { Dialog, openDialog } from "../../ui/Dialog";
import { showContextMenu } from "../../ui/ContextMenu";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage } from "../../util";
import "./tools.css";

/** Worktrees: list, add, remove, open as a project. */
export function openWorktrees(root: string) {
  return openDialog((close) => <WorktreesDialog root={root} close={() => close()} />);
}

function WorktreesDialog({ root, close }: { root: string; close: () => void }) {
  const [list, setList] = useState<WorktreeInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const l = (await ToolsService.Worktrees(root)) ?? [];
      setList(l);
      setError(null);
      setSelected((s) => (s && l.some((w) => w.path === s) ? s : (l[0]?.path ?? null)));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root]);
  useEffect(() => {
    load();
  }, [load]);

  const wt = list?.find((w) => w.path === selected) ?? null;

  const add = async () => {
    const ok = await openDialog<boolean>((c) => <AddWorktreeDialog root={root} close={c} />);
    if (ok) load();
  };

  const remove = async (w: WorktreeInfo) => {
    const ok = await confirm({
      title: "Remove Worktree",
      message: "Delete this worktree's folder? Its branch is kept.",
      details: [w.path],
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await ToolsService.RemoveWorktree(root, w.path, false);
    } catch (err) {
      // Local changes or untracked files: offer --force.
      const force = await confirm({
        title: "Remove Worktree",
        message: `${errorMessage(err)}\n\nRemove it anyway? Uncommitted changes in it are lost.`,
        details: [w.path],
        confirmLabel: "Force Remove",
        danger: true,
      });
      if (force) {
        try {
          await ToolsService.RemoveWorktree(root, w.path, true);
        } catch (err2) {
          notifyError("Removing the worktree failed", err2);
        }
      }
    } finally {
      setBusy(false);
      load();
    }
  };

  const openProject = async (w: WorktreeInfo) => {
    try {
      const r = await ProjectService.Add(w.path);
      close();
      runAction("project.open", r);
    } catch (err) {
      notifyError("Opening the worktree failed", err);
    }
  };

  const prune = async () => {
    try {
      await ToolsService.PruneWorktrees(root);
      notify({ kind: "info", title: "Stale worktrees pruned" });
    } catch (err) {
      notifyError("Prune failed", err);
    }
    load();
  };

  return (
    <Dialog
      title="Worktrees"
      onClose={close}
      width={760}
      footer={
        <>
          <button onClick={prune} title="Forget worktrees whose folders were deleted">
            Prune
          </button>
          <span className="spacer" />
          <button onClick={close}>Close</button>
        </>
      }
    >
      {error && <p className="error-text">{error}</p>}
      <div className="tools-layout">
        <div className="tools-table" role="listbox" aria-label="Worktrees">
          {list === null && <div className="muted small tools-row">Loading…</div>}
          {list?.map((w) => (
            <div
              key={w.path}
              role="option"
              aria-selected={w.path === selected}
              className={`tools-row worktree-row ${w.path === selected ? "selected" : ""}`}
              onMouseDown={() => setSelected(w.path)}
              onDoubleClick={() => !w.current && !w.bare && openProject(w)}
              onContextMenu={(e) => {
                setSelected(w.path);
                showContextMenu(e, [
                  { label: "Open as Project", disabled: w.current || w.bare || w.prunable, onClick: () => openProject(w) },
                  { separator: true },
                  { label: "Remove…", danger: true, disabled: w.main, onClick: () => remove(w) },
                ]);
              }}
              title={w.path}
            >
              <span className="worktree-path">
                {shortPath(w.path)}
                {w.current && <span className="tag">this project</span>}
                {w.main && <span className="tag">main</span>}
                {w.locked && <span className="tag">locked</span>}
                {w.prunable && <span className="tag warn">missing</span>}
              </span>
              <span className="muted">{w.bare ? "bare" : w.branch || (w.detached ? `detached ${w.head.slice(0, 8)}` : "")}</span>
            </div>
          ))}
        </div>
        <div className="tools-buttons">
          <button className="primary" onClick={add}>
            Add…
          </button>
          <button disabled={!wt || wt.current || wt.bare || wt.prunable} onClick={() => wt && openProject(wt)}>
            Open as Project
          </button>
          <button disabled={!wt || wt.main || busy} onClick={() => wt && remove(wt)}>
            Remove…
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function AddWorktreeDialog({ root, close }: { root: string; close: (v?: boolean) => void }) {
  const [path, setPath] = useState("");
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [branch, setBranch] = useState("");
  const [startPoint, setStartPoint] = useState("");
  const [branches, setBranches] = useState<BranchRef[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    GitService.Branches(root)
      .then((b) => setBranches((b ?? []).filter((x) => !x.remote && !x.current)))
      .catch(() => {});
  }, [root]);

  const browse = async () => {
    try {
      const p = await ToolsService.ChooseFolder(root);
      if (p) setPath(p);
    } catch (err) {
      notifyError("Choosing a folder failed", err);
    }
  };

  const valid = path.trim() !== "" && (mode === "existing" ? branch !== "" : branch.trim() !== "" && !/\s/.test(branch.trim()));

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      await ToolsService.AddWorktree(root, { path: path.trim(), branch: branch.trim(), newBranch: mode === "new", startPoint: mode === "new" ? startPoint.trim() : "" });
      notify({ kind: "success", title: "Worktree added", message: path.trim() });
      close(true);
    } catch (err) {
      notifyError("Adding the worktree failed", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Add Worktree"
      onClose={() => close(false)}
      width={520}
      footer={
        <>
          <button onClick={() => close(false)}>Cancel</button>
          <button className="primary" disabled={!valid || busy} onClick={submit}>
            Add Worktree
          </button>
        </>
      }
    >
      <label className="field">
        <span>Folder (relative paths are next to this repository)</span>
        <div className="field-row">
          <input className="input grow" value={path} placeholder="../my-feature" onChange={(e) => setPath(e.target.value)} />
          <button onClick={browse}>Browse…</button>
        </div>
      </label>
      <div className="field-row">
        <label className="toggle">
          <input type="radio" checked={mode === "new"} onChange={() => (setMode("new"), setBranch(""))} /> New branch
        </label>
        <label className="toggle">
          <input type="radio" checked={mode === "existing"} onChange={() => (setMode("existing"), setBranch(branches[0]?.name ?? ""))} /> Existing branch
        </label>
      </div>
      {mode === "new" ? (
        <>
          <label className="field">
            <span>Branch name</span>
            <input className="input" value={branch} placeholder="feature/name" onChange={(e) => setBranch(e.target.value)} />
          </label>
          <label className="field">
            <span>Start from (empty = current HEAD)</span>
            <input className="input" value={startPoint} placeholder="HEAD" onChange={(e) => setStartPoint(e.target.value)} />
          </label>
        </>
      ) : (
        <label className="field">
          <span>Branch</span>
          <select className="input" value={branch} onChange={(e) => setBranch(e.target.value)}>
            {branches.length === 0 && <option value="">No other local branches</option>}
            {branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}
