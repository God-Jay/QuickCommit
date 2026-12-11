/**
 * Branches (M2.3, M2.5): the branch popup, checkout with Smart Checkout,
 * new branch, merge, rebase, compare and tags. Importing this module
 * registers its actions.
 */
import { loadBranches } from "./common";
import { registerAction } from "../../actions";
import { notifyError } from "../../ui/toast";
import { openBranchPopup } from "./BranchPopup";
import { checkout } from "./checkout";
import { openCompareDialog, openWorktreeDiffDialog } from "./CompareDialog";
import { openCheckoutRevisionDialog, openMergeDialog, openNewTagDialog, openRebaseDialog } from "./dialogs";
import { openNewBranchDialog } from "./NewBranchDialog";
import { deleteLocalBranch, deleteRemoteBranch, itemMenu, type PopupItem } from "./branchMenu";
import type { MenuItem } from "../../ui/ContextMenu";

export { checkout, createBranch } from "./checkout";
export { reportIntegrate, showConflicts } from "./common";
export { CommitRow, FileRow, FilesDiff } from "./FilesDiff";

registerAction("branches.popup", (root: string) => openBranchPopup(root));
registerAction("branch.new", (root: string, startPoint?: string) => openNewBranchDialog(root, startPoint));

/** branch.checkout(root, name): a local branch, a remote branch (origin/x → tracking branch), a tag or a revision. */
registerAction("branch.checkout", async (root: string, name: string) => {
  try {
    const list = await loadBranches(root);
    const remote = !!list && !list.local.some((b) => b.name === name) && list.remote.some((b) => b.name === name);
    return checkout(root, { ref: name, remote, newBranch: "" }, name);
  } catch (err) {
    notifyError(`Could not check out ${name}`, err);
    return false;
  }
});

// Not in the shared list, but available to other areas:
registerAction("merge.open", (root: string, branch?: string) => openMergeDialog(root, branch));
registerAction("rebase.open", (root: string, onto?: string) => openRebaseDialog(root, onto));
registerAction("tag.new", (root: string, commit?: string) => openNewTagDialog(root, commit));
registerAction("revision.checkout", (root: string) => openCheckoutRevisionDialog(root));
registerAction("branch.compare", (root: string, base: string, other: string) => openCompareDialog(root, base, other));
registerAction("diff.worktree", (root: string, ref: string) => openWorktreeDiffDialog(root, ref));
/** branch.delete(root, name, remote): a local branch (unmerged ones after a confirmation), or a branch on its remote. */
registerAction("branch.delete", async (root: string, name: string, remote: boolean) => {
  try {
    const list = await loadBranches(root);
    const b = (remote ? list.remote : list.local).find((x) => x.name === name);
    if (!b) throw new Error(`No branch ${name}`);
    if (remote) await deleteRemoteBranch(root, b);
    else await deleteLocalBranch(root, b.name, b.hash);
  } catch (err) {
    notifyError(`Could not delete ${name}`, err);
  }
});

/**
 * refs.menu(root, refs) => Promise<MenuItem[]>: a "Branch 'x'" or "Tag 'x'"
 * submenu for each branch and tag, the same as in the branch popup (for the
 * Log's commit menu). Refs that no longer exist are left out.
 */
registerAction("refs.menu", async (root: string, refs: { name: string; kind: string }[]): Promise<MenuItem[]> => {
  const list = await loadBranches(root);
  const none = () => undefined;
  const out: MenuItem[] = [];
  for (const r of refs) {
    let item: PopupItem | null = null;
    if (r.kind === "branch") {
      const b = list.local.find((x) => x.name === r.name);
      if (b) item = { kind: "local", b };
    } else if (r.kind === "remote") {
      const b = list.remote.find((x) => x.name === r.name);
      if (b) item = { kind: "remote", b };
    } else if (r.kind === "tag") {
      const t = list.tags.find((x) => x.name === r.name);
      if (t) item = { kind: "tag", t };
    }
    if (item) out.push({ label: `${item.kind === "tag" ? "Tag" : "Branch"} '${r.name}'`, submenu: itemMenu(root, list, item, none, none) });
  }
  return out;
});
