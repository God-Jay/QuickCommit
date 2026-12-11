/**
 * A small action bus so feature areas can call each other without importing
 * each other's components (and without merge conflicts between them).
 *
 * The owner of an action registers it once at module load:
 *   registerAction("push.open", (root: string) => openPushDialog(root));
 * Anyone can run it:
 *   runAction("push.open", root);
 * runAction on an action nobody registered shows a "not available" toast.
 *
 * Known actions and their owners (keep this list current):
 *
 *   toolwindow.show   (root, id)                      ProjectView          — activate a tool window in a project tab
 *   toolwindow.hide   (root, id)                      ProjectView          — hide a tool window if it is shown
 *   editor.show       (root)                          ProjectView          — bring up the open files: the Project window, unless no left window is open (they show then)
 *   project.open      (root)                          MainApp              — switch to (or open) a project's tab
 *
 *   commit.open       (root)                          local changes        — focus the Commit tool window
 *   rollback.paths    (root, paths: string[])         local changes        — rollback with confirmation
 *   shelve.paths      (root, paths: string[])         local changes
 *   commitAndPush     (root)                          local changes        — commit then open the push dialog
 *   rollback.hunk     (root, path, hunk: {oldStart, oldLines, newStart, newLines}) local changes — revert one hunk of a file to HEAD
 *   changes.refresh   (root)                          local changes        — reload the changes tree
 *
 *   log.show          (root, opts?: {hash?, branch?, path?})  log          — open the Log, optionally selecting/filtering
 *   commit.details    (root, hash)                    log                  — show a commit's details
 *
 *   branches.popup    (root)                          branches & remotes   — open the branch popup
 *   push.open         (root, opts?: {upTo?: string})  branches & remotes   — Push dialog
 *   pull.open         (root)                          branches & remotes
 *   fetch             (root)                          branches & remotes
 *   update.project    (root)                          branches & remotes   — ⌘T
 *   branch.new        (root, startPoint?: string)     branches & remotes
 *   branch.checkout   (root, name: string)            branches & remotes   — smart checkout
 *   merge.open        (root, branch?)                 branches & remotes
 *   rebase.open       (root, onto?)                   branches & remotes
 *   tag.new           (root, commit?)                 branches & remotes
 *   revision.checkout (root)                          branches & remotes   — Checkout Tag or Revision…
 *   branch.compare    (root, base, other)             branches & remotes
 *   diff.worktree     (root, ref)                     branches & remotes   — Show Diff with Working Tree
 *   branch.delete     (root, name, remote: boolean)   branches & remotes   — delete a local branch, or one on its remote
 *   refs.menu         (root, refs: {name, kind}[]) => Promise<MenuItem[]>  branches & remotes — "Branch 'x'" / "Tag 'x'" submenus, as in the branch popup
 *   update.run        (root, rebase: boolean)         branches & remotes
 *   remotes.open      (root)                          branches & remotes
 *   clone.open        ()                              branches & remotes
 *
 *   history.file      (root, path)                    history & files      — Show History
 *   annotate.file     (root, path, line?)             history & files      — open file with annotations
 *   file.open         (root, path, line?)             history & files      — read-only viewer
 *   diff.revisions    (root, {path?, from, to})       history & files      — compare two revisions
 *   compare.branches  (root, a?, b?)                  history & files      — files changed between two refs
 *
 *   conflicts.open    (root)                          conflicts & tools    — conflict list / merge tool
 *   stash.create      (root)                          conflicts & tools
 *   vcs.popup         (root)                          conflicts & tools    — ⌃V quick list
 *   patch.create      (root, opts)                    conflicts & tools
 *   patch.apply       (root)                          conflicts & tools
 *   checks.beforeCommit (root, paths: string[]) => Promise<boolean>  conflicts & tools — run the before-commit checks; false = don't commit
 *   settings.open     ()                              conflicts & tools
 *   stash.list        (root)                          conflicts & tools    — show the Stash tool window
 *   worktrees.open    (root)                          conflicts & tools    — Worktrees dialog
 *
 *   terminal.open     (root, path?)                   terminal             — new Terminal tab in path's folder (main window only)
 *   terminal.show     (root)                          terminal             — show the Terminal, starting a shell if there is none
 */
import { notify } from "./ui/toast";

type Fn = (...args: any[]) => unknown;
const registry = new Map<string, Fn>();

export function registerAction(name: string, fn: Fn) {
  registry.set(name, fn);
}

export function hasAction(name: string): boolean {
  return registry.has(name);
}

export function runAction(name: string, ...args: unknown[]): unknown {
  const fn = registry.get(name);
  if (!fn) {
    notify({ kind: "info", title: "Not available yet", message: name });
    return undefined;
  }
  return fn(...args);
}
