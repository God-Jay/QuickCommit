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

export type IgnoreFile = ".gitignore" | ".git/info/exclude";

/** Asks, then adds the patterns (paths, folders ending in "/") to the root .gitignore or to .git/info/exclude. Resolves true when done. */
export async function ignorePaths(root: string, file: IgnoreFile, patterns: string[]): Promise<boolean> {
  if (patterns.length === 0) return false;
  const ok = await confirm({
    title: `Add to ${file}`,
    message: file === ".gitignore" ? "Add these entries to the .gitignore at the repository root?" : "Add these entries to .git/info/exclude? They are ignored in this clone only.",
    details: patterns.map((p) => `/${p}`),
    confirmLabel: "Add",
  });
  if (!ok) return false;
  try {
    await (file === ".gitignore" ? ChangesService.Ignore(root, patterns) : ChangesService.Exclude(root, patterns));
    return true;
  } catch (err) {
    notifyError(`Could not add to ${file}`, err);
    return false;
  } finally {
    refreshChanges(root);
  }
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

export interface ShelveOpts {
  name?: string;
  changelist?: string;
  /** Shelve only these lines of their files (paths given here are left out of `paths`). */
  partial?: FileSelection[];
  /** Runs after a successful shelve, before the change list refreshes. */
  onShelved?: () => void;
}

/** Asks for a description, then shelves the files and line selections. */
export async function shelvePaths(root: string, paths: string[], o: ShelveOpts = {}): Promise<boolean> {
  const partial = o.partial ?? [];
  const inPart = new Set(partial.map((p) => p.path));
  const whole = paths.filter((p) => !inPart.has(p));
  const count = whole.length + partial.length;
  if (count === 0) return false;
  const what =
    whole.length === 0 && partial.length === 1
      ? "part of 1 file"
      : `${count === 1 ? "1 file" : `${count} files`}${partial.length > 0 ? `, ${partial.length} of them in part` : ""}`;
  const name = await prompt({
    title: "Shelve Changes",
    label: `Description (${what}; rolled back after shelving)`,
    initial: o.name ?? "Shelved changes",
    confirmLabel: "Shelve",
    validate: (v) => (v.trim() ? null : "Enter a description"),
  });
  if (name === null) return false;
  try {
    const s = await ChangesService.Shelve(root, whole, partial, name, o.changelist ?? "");
    o.onShelved?.();
    const n = s?.files?.length ?? count;
    notify({
      kind: "success",
      title: "Changes shelved",
      message: `${n === 1 ? "1 file" : `${n} files`} in “${name}”`,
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
