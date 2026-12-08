import { useCallback, useEffect, useState } from "react";
import { ToolsService } from "../../../bindings/quickcommit";
import type { Stash, StashFile } from "../../../bindings/quickcommit/internal/git/models";
import { runAction } from "../../actions";
import { useRepoChanged } from "../../api";
import { baseName, relativeTime } from "../../format";
import { Refresh } from "../../icons";
import { confirm, prompt } from "../../ui/confirm";
import { showContextMenu } from "../../ui/ContextMenu";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { RevisionDiff } from "../RevisionDiff";
import { openStashCreate } from "./StashDialog";
import "./tools.css";

const STATUS_LETTER: Record<string, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflict: "C" };

/** The Stash tool window: stash entries, the files of the selected one, and a diff. */
export function StashWindow({ root, visible, dark }: { root: string; visible: boolean; dark: boolean }) {
  const [stashes, setStashes] = useState<Stash[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [files, setFiles] = useState<StashFile[] | null>(null);
  const [file, setFile] = useState<StashFile | null>(null);
  const [restoreIndex, setRestoreIndex] = usePersistentState("qc.stash.restoreIndex", false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = (await ToolsService.Stashes(root)) ?? [];
      setStashes(list);
      setError(null);
      setSelected((s) => (s && list.some((x) => x.hash === s) ? s : (list[0]?.hash ?? null)));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);
  useRepoChanged(root, () => visible && load());

  useEffect(() => {
    setFiles(null);
    setFile(null);
    if (!selected) return;
    let stale = false;
    ToolsService.StashFiles(root, selected)
      .then((f) => {
        if (stale) return;
        setFiles(f ?? []);
        setFile((f ?? [])[0] ?? null);
      })
      .catch((err) => !stale && setError(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, selected]);

  const stash = stashes?.find((s) => s.hash === selected) ?? null;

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

  const apply = (s: Stash, pop: boolean) =>
    run(pop ? "Pop failed" : "Apply failed", async () => {
      const res = await ToolsService.StashApply(root, s.hash, pop, restoreIndex);
      if (res?.conflicts) {
        notify({ kind: "info", title: "Stash applied with conflicts", message: pop ? "The stash was kept. Resolve the conflicts, then drop it." : "Resolve the conflicts to finish." });
        runAction("conflicts.open", root);
      } else notify({ kind: "success", title: pop ? "Stash popped" : "Stash applied", message: s.message });
    });

  const asBranch = async (s: Stash) => {
    const name = await prompt({
      title: "Apply as New Branch",
      label: `New branch, created at the commit ${s.ref} was made on`,
      placeholder: "branch-name",
      confirmLabel: "Create Branch",
      validate: (v) => (!v.trim() ? "Enter a branch name" : /\s/.test(v.trim()) || v.startsWith("-") ? "Not a valid branch name" : null),
    });
    if (!name) return;
    run("Apply as new branch failed", async () => {
      await ToolsService.StashBranch(root, s.hash, name.trim());
      notify({ kind: "success", title: `Switched to new branch ${name.trim()}`, message: "The stash was applied and dropped." });
    });
  };

  const drop = async (s: Stash) => {
    if (!(await confirm({ title: "Drop Stash", message: "Delete this stash? Its changes are lost.", details: [`${s.ref}: ${s.message}`], confirmLabel: "Drop", danger: true }))) return;
    run("Drop failed", () => ToolsService.StashDrop(root, s.hash));
  };

  const clear = async () => {
    const list = stashes ?? [];
    if (list.length === 0) return;
    if (!(await confirm({ title: "Clear Stashes", message: `Delete all ${list.length} stashes? Their changes are lost.`, details: list.map((s) => `${s.ref}: ${s.message}`), confirmLabel: "Clear All", danger: true }))) return;
    run("Clear failed", () => ToolsService.StashClear(root));
  };

  const menu = (e: React.MouseEvent, s: Stash) =>
    showContextMenu(e, [
      { label: "Apply", onClick: () => apply(s, false) },
      { label: "Pop", onClick: () => apply(s, true) },
      { label: "Apply as New Branch…", onClick: () => asBranch(s) },
      { separator: true },
      { label: "Drop", danger: true, onClick: () => drop(s) },
    ]);

  // Diff sides: tracked changes against stash^1, untracked files from stash^3.
  let from = "";
  let to = "";
  if (stash && file) {
    if (file.untracked) to = `${stash.hash}^3`;
    else {
      from = file.status === "added" ? "" : `${stash.hash}^1`;
      to = file.status === "deleted" ? "" : stash.hash;
    }
  }

  return (
    <div className="stash-window">
      <div className="toolbar">
        <span className="tool-title">Stash</span>
        <button className="icon-btn" title="Refresh" onClick={load}>
          <Refresh />
        </button>
        <span className="sep" />
        <button className="tool-btn" onClick={() => openStashCreate(root).then(load)}>
          Stash Changes…
        </button>
        <button className="tool-btn" disabled={!stash || busy} onClick={() => stash && apply(stash, false)}>
          Apply
        </button>
        <button className="tool-btn" disabled={!stash || busy} onClick={() => stash && apply(stash, true)}>
          Pop
        </button>
        <button className="tool-btn" disabled={!stash || busy} onClick={() => stash && asBranch(stash)}>
          Apply as New Branch…
        </button>
        <label className="toggle small" title="Also restore what was staged (git stash apply --index)">
          <input type="checkbox" checked={restoreIndex} onChange={(e) => setRestoreIndex(e.target.checked)} /> Restore index
        </label>
        <span className="spacer" />
        <button className="tool-btn" disabled={!stash || busy} onClick={() => stash && drop(stash)}>
          Drop
        </button>
        <button className="tool-btn" disabled={!stashes?.length || busy} onClick={clear}>
          Clear
        </button>
      </div>
      {error && <div className="tools-error error-text small">{error}</div>}
      {stashes && stashes.length === 0 ? (
        <div className="empty tools-empty">No stashes</div>
      ) : (
        <div className="stash-body">
          <div className="stash-list" role="listbox" aria-label="Stashes">
            {stashes?.map((s) => (
              <div
                key={s.hash}
                role="option"
                aria-selected={s.hash === selected}
                className={`tools-row stash-row ${s.hash === selected ? "selected" : ""}`}
                onMouseDown={() => setSelected(s.hash)}
                onDoubleClick={() => apply(s, false)}
                onContextMenu={(e) => {
                  setSelected(s.hash);
                  menu(e, s);
                }}
                title={s.message}
              >
                <span className="stash-msg">{s.message}</span>
                <span className="muted small">
                  {s.ref} · {relativeTime(s.time)}
                  {s.hasUntracked ? " · untracked" : ""}
                </span>
              </div>
            ))}
          </div>
          <div className="stash-files" role="listbox" aria-label="Files">
            {files === null && stash && <div className="muted small tools-row">Loading…</div>}
            {files?.map((f) => (
              <div
                key={`${f.untracked ? "u" : "t"}:${f.path}`}
                role="option"
                aria-selected={file === f}
                className={`tools-row ${file === f ? "selected" : ""}`}
                onMouseDown={() => setFile(f)}
                title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
              >
                <span className={`st-${f.status} stash-status`}>{STATUS_LETTER[f.status] ?? "?"}</span>
                <span className={`st-${f.status}`}>{baseName(f.path)}</span>
                <span className="muted small tools-dir">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
              </div>
            ))}
          </div>
          <div className="stash-diff">
            {stash && file ? (
              <RevisionDiff root={root} path={file.path} oldPath={file.origPath} from={from} to={to} dark={dark} />
            ) : (
              <div className="empty tools-empty">Select a file to see its changes</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
