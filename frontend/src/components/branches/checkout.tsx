import { BranchService, type CheckoutOutcome } from "../../../bindings/quickcommit";
import { CheckoutMode, type CheckoutRequest } from "../../../bindings/quickcommit/internal/git/models";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { short, showConflicts } from "./common";
import "./branches.css";

type Choice = "smart" | "force";

/** Asks what to do when local changes are in the way of a checkout. */
function askLocalChanges(target: string, files: string[]): Promise<Choice | undefined> {
  return openDialog<Choice>((close) => (
    <Dialog
      title="Local Changes Would Be Overwritten"
      onClose={() => close()}
      width={560}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button className="danger" onClick={() => close("force")} title="Discard the local changes in these files">
            Force Checkout
          </button>
          <button className="primary" onClick={() => close("smart")} data-autofocus>
            Smart Checkout
          </button>
        </>
      }
    >
      <p className="dialog-message">
        Checking out <strong>{target}</strong> would overwrite local changes in these files.
      </p>
      <ul className="dialog-details">
        {files.slice(0, 50).map((f) => (
          <li key={f}>{f}</li>
        ))}
        {files.length > 50 && <li className="muted">…and {files.length - 50} more</li>}
      </ul>
      <p className="muted small">
        Smart Checkout stashes your changes, checks out {target} and restores them. Force Checkout discards the local changes in your working tree
        (tracked and untracked files that are in the way).
      </p>
    </Dialog>
  ));
}

/** Reports the outcome of a finished checkout. */
function reportCheckout(root: string, label: string, out: CheckoutOutcome | null) {
  if (!out) return;
  if (out.status === "conflicts") {
    showConflicts(
      root,
      `Checked out ${label}, with conflicts`,
      `Restoring your local changes conflicted. They are kept in the stash (${short(out.stash)}) until the conflicts are resolved.`,
    );
    return;
  }
  notify({ kind: "success", title: out.branch ? `Checked out ${out.branch}` : `Checked out ${label}`, message: out.branch ? undefined : "HEAD is detached." });
}

/**
 * Checks out a branch, tag or revision. When local changes are in the way,
 * offers Smart Checkout (stash, checkout, unstash) or Force Checkout.
 * Resolves true when the checkout happened.
 */
export async function checkout(root: string, req: CheckoutRequest, label = req.ref): Promise<boolean> {
  try {
    let out = await BranchService.Checkout(root, req, CheckoutMode.CheckoutNormal);
    if (out?.status === "localChanges") {
      const choice = await askLocalChanges(label, out.files ?? []);
      if (!choice) return false;
      out = await BranchService.Checkout(root, req, choice === "smart" ? CheckoutMode.CheckoutSmart : CheckoutMode.CheckoutForce);
      if (out?.status === "localChanges") {
        notify({ kind: "error", title: "Checkout failed", message: (out.files ?? []).join("\n") });
        return false;
      }
    }
    reportCheckout(root, label, out);
    return true;
  } catch (err) {
    notifyError(`Could not check out ${label}`, err);
    return false;
  }
}

/**
 * Creates a branch and, when asked, checks it out with the same local-changes
 * handling as checkout().
 */
export async function createBranch(root: string, name: string, startPoint: string, doCheckout: boolean, overwrite: boolean): Promise<boolean> {
  try {
    const out = await BranchService.NewBranch(root, { name, startPoint, checkout: doCheckout, overwrite });
    if (out?.status === "localChanges") {
      // Create it first, then check it out the careful way.
      await BranchService.NewBranch(root, { name, startPoint, checkout: false, overwrite });
      return checkout(root, { ref: name, remote: false, newBranch: "" });
    }
    notify({ kind: "success", title: doCheckout ? `Created and checked out ${name}` : `Created branch ${name}` });
    return true;
  } catch (err) {
    notifyError(`Could not create ${name}`, err);
    return false;
  }
}
