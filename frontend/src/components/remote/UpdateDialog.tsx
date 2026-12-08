import { useState } from "react";
import { RemoteService } from "../../../bindings/quickcommit";
import type { UpdateResult } from "../../../bindings/quickcommit/internal/git/models";
import { getSettings } from "../../settings";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { usePrefersDark } from "../../util";
import { FilesDiff, showConflicts } from "../branches";
import "./remote.css";

/** Update Project (⌘T): choose merge or rebase (default from settings), then update. */
export async function openUpdateDialog(root: string) {
  const method = (await getSettings()).updateMethod === "rebase" ? "rebase" : "merge";
  const choice = await openDialog<"merge" | "rebase">((close) => <UpdateDialog initial={method} close={close} />);
  if (choice) await updateProject(root, choice === "rebase");
}

function UpdateDialog({ initial, close }: { initial: "merge" | "rebase"; close: (v?: "merge" | "rebase") => void }) {
  const [method, setMethod] = useState(initial);
  return (
    <Dialog
      title="Update Project"
      onClose={() => close()}
      width={420}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button className="primary" onClick={() => close(method)} data-autofocus>
            Update
          </button>
        </>
      }
    >
      <p className="dialog-message">Fetch, then bring the current branch up to date with its upstream.</p>
      <div className="rm-radios" role="radiogroup" aria-label="Update type" onKeyDown={(e) => e.key === "Enter" && close(method)}>
        <label className="field-row">
          <input type="radio" name="update-method" checked={method === "merge"} onChange={() => setMethod("merge")} />
          Merge the incoming changes into the current branch
        </label>
        <label className="field-row">
          <input type="radio" name="update-method" checked={method === "rebase"} onChange={() => setMethod("rebase")} />
          Rebase the current branch on top of the incoming changes
        </label>
      </div>
      <p className="muted small">Local changes are stashed before the update and restored after it. The default is in Settings.</p>
    </Dialog>
  );
}

/** Runs Update Project and reports what came in. */
export async function updateProject(root: string, rebase: boolean): Promise<UpdateResult | null> {
  try {
    const res = await RemoteService.Update(root, { rebase });
    if (!res) return null;
    const stash = res.stash ? res.stash.slice(0, 8) : "";
    switch (res.status) {
      case "upToDate":
        notify({ kind: "info", title: "All files are up to date", message: res.upstream ? `Nothing new on ${res.upstream}.` : undefined });
        break;
      case "noUpstream":
        notify({ kind: "info", title: "Fetched", message: "The current branch has no upstream, so nothing was merged. Push it with an upstream, or set one in the branch popup." });
        break;
      case "conflicts":
        showConflicts(root, "Update: conflicts", `${rebase ? "Rebasing onto" : "Merging"} ${res.upstream} stopped on conflicts.${stash ? ` Your local changes are in the stash (${stash}); unstash them when you're done.` : ""}`);
        break;
      case "stashConflicts":
        summary(root, res, `Updated, but restoring your local changes conflicted. They are kept in the stash (${stash}).`);
        showConflicts(root, "Local changes conflict", `Restoring your local changes after the update conflicted. The stash (${stash}) is kept.`);
        break;
      default:
        summary(root, res);
    }
    return res;
  } catch (err) {
    notifyError("Update failed", err);
    return null;
  }
}

function summary(root: string, res: UpdateResult, extra?: string) {
  const files = res.files ?? [];
  const title = `${res.commits} commit${res.commits === 1 ? "" : "s"} received, ${files.length} file${files.length === 1 ? "" : "s"} changed`;
  notify({
    kind: "success",
    title: "Project updated",
    message: extra ? `${title}\n${extra}` : title,
    actions: files.length > 0 ? [{ label: "View Changes", onClick: () => openDialog<void>((close) => <UpdateSummary root={root} res={res} close={close} />) }] : undefined,
  });
}

function UpdateSummary({ root, res, close }: { root: string; res: UpdateResult; close: () => void }) {
  const dark = usePrefersDark();
  return (
    <Dialog title={`Updated from ${res.upstream}: ${res.old.slice(0, 8)}..${res.new.slice(0, 8)}`} onClose={close} large>
      <div className="bp-compare">
        <FilesDiff root={root} files={res.files ?? []} from={res.old} to={res.new} dark={dark} />
      </div>
    </Dialog>
  );
}
