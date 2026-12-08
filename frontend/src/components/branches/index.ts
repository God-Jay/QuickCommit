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
import { deleteLocalBranch, deleteRemoteBranch } from "./branchMenu";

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
