/**
 * Local-changes actions on the action bus (see actions.ts), and the
 * operations behind them that the commit workspace and the shelf share.
 */
import { ChangesService } from "../../../bindings/quickcommit";
import type { FileSelection } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, registerAction, runAction } from "../../actions";
import { confirm, prompt } from "../../ui/confirm";
import { notify, notifyError } from "../../ui/toast";
import { confirmRollback } from "./dialogs";

/** A mounted commit workspace, so actions can reach it. */
export interface WorkspaceHandle {
  root: string;
  mode: "dialog" | "tool";
  refresh(): void;
  /** Commit now and push afterwards, or arm that for the next commit. */
  commitAndPush(): void;
  showShelf?(): void;
}

const workspaces = new Set<WorkspaceHandle>();
const pendingPush = new Set<string>();
const pendingShelf = new Set<string>();

export function registerWorkspace(h: WorkspaceHandle): () => void {
  workspaces.add(h);
  if (pendingPush.delete(h.root)) setTimeout(() => h.commitAndPush(), 0);
  if (pendingShelf.delete(h.root)) setTimeout(() => h.showShelf?.(), 0);
  return () => workspaces.delete(h);
}

function workspaceFor(root: string): WorkspaceHandle | undefined {
  const list = [...workspaces].filter((w) => w.root === root);
  return list.find((w) => w.mode === "tool") ?? list[0];
}

export function refreshChanges(root: string) {
  for (const w of workspaces) if (w.root === root) w.refresh();
}

/** Asks, then rolls whole files back. Resolves true when done. */
export async function rollbackPaths(root: string, paths: string[]): Promise<boolean> {
  try {
    const lc = await ChangesService.Load(root);
    const want = new Set(paths);
    const changes = (lc?.snapshot?.changes ?? []).filter((c) => want.has(c.path));
    if (changes.length === 0) {
      notify({ kind: "info", title: "Nothing to roll back", message: "The selected files have no changes." });
      return false;
    }
    const opts = await confirmRollback(changes);
    if (!opts) return false;
    await ChangesService.Rollback(
      root,
      changes.map((c) => c.path),
      opts.deleteAdded,
    );
    notify({ kind: "success", title: `Rolled back ${changes.length === 1 ? changes[0].path : `${changes.length} files`}` });
    refreshChanges(root);
    return true;
  } catch (err) {
    notifyError("Rollback failed", err);
    refreshChanges(root);
    return false;
  }
}

/** Asks, then rolls back hunks or lines of one file. */
export async function rollbackSelection(root: string, sel: FileSelection, what: string): Promise<boolean> {
  const ok = await confirm({
    title: "Rollback Changes",
    message: `Roll back ${what} in this file to HEAD? The change is lost.`,
    details: [sel.path],
    confirmLabel: "Rollback",
    danger: true,
  });
  if (!ok) return false;
  try {
    await ChangesService.RollbackLines(root, sel);
    refreshChanges(root);
    return true;
  } catch (err) {
    notifyError("Rollback failed", err);
    refreshChanges(root);
    return false;
  }
}

/** Asks for a description, then shelves the files. */
export async function shelvePaths(root: string, paths: string[], o: { name?: string; changelist?: string } = {}): Promise<boolean> {
  if (paths.length === 0) return false;
  const name = await prompt({
    title: "Shelve Changes",
    label: `Description (${paths.length === 1 ? "1 file" : `${paths.length} files`}; they are rolled back after shelving)`,
    initial: o.name ?? "Shelved changes",
    confirmLabel: "Shelve",
    validate: (v) => (v.trim() ? null : "Enter a description"),
  });
  if (name === null) return false;
  try {
    const s = await ChangesService.Shelve(root, paths, name, o.changelist ?? "");
    notify({
      kind: "success",
      title: "Changes shelved",
      message: `${s?.files?.length ?? paths.length} files in “${name}”`,
      actions: hasAction("toolwindow.show") ? [{ label: "Show Shelf", onClick: () => showShelf(root) }] : undefined,
    });
    refreshChanges(root);
    return true;
  } catch (err) {
    notifyError("Shelve failed", err);
    refreshChanges(root);
    return false;
  }
}

/** Shows the Shelf tab of the Commit tool window. */
export function showShelf(root: string) {
  const w = [...workspaces].find((x) => x.root === root && x.mode === "tool");
  if (w?.showShelf) {
    runAction("toolwindow.show", root, "commit");
    w.showShelf();
    return;
  }
  pendingShelf.add(root);
  runAction("toolwindow.show", root, "commit");
}

registerAction("commit.open", (root: string) => runAction("toolwindow.show", root, "commit"));

registerAction("changes.refresh", (root: string) => refreshChanges(root));

registerAction("rollback.paths", (root: string, paths: string[]) => rollbackPaths(root, paths));

/**
 * rollback.hunk(root, path, {oldStart, oldLines, newStart, newLines}, opts?)
 * Numbers are unified-diff hunk numbers (as in `git diff -U0`: a count of 0
 * means start is the line before). Asks first unless opts.confirmed is set
 * by a caller that already asked. Resolves true when rolled back.
 */
registerAction("rollback.hunk", async (root: string, path: string, hunk: { oldStart: number; oldLines: number; newStart: number; newLines: number }, opts?: { confirmed?: boolean }) => {
  const n = hunk.newLines > 0 ? hunk.newLines : hunk.oldLines;
  const start = hunk.newLines > 0 ? hunk.newStart : hunk.oldStart;
  const where = n <= 1 ? `line ${start}` : `lines ${start}–${start + n - 1}`;
  const ok = opts?.confirmed === true || await confirm({
    title: "Rollback Change",
    message: `Roll back the change at ${where} to HEAD? The change is lost.`,
    details: [path],
    confirmLabel: "Rollback",
    danger: true,
  });
  if (!ok) return false;
  try {
    await ChangesService.RollbackRange(root, path, hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines);
    refreshChanges(root);
    return true;
  } catch (err) {
    notifyError("Rollback failed", err);
    return false;
  }
});

registerAction("shelve.paths", (root: string, paths: string[]) => shelvePaths(root, paths));

registerAction("commitAndPush", (root: string) => {
  const w = workspaceFor(root);
  if (w) {
    if (w.mode === "tool") runAction("toolwindow.show", root, "commit");
    w.commitAndPush();
    return;
  }
  pendingPush.add(root);
  runAction("toolwindow.show", root, "commit");
});
