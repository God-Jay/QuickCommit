/**
 * Fetch, pull, push, Update Project, remotes and clone (M2.4, M2.5).
 * Importing this module registers its actions (and the branch actions)
 * and the credential prompt listener.
 */
import { useState } from "react";
import { RemoteService } from "../../../bindings/quickcommit";
import { registerAction } from "../../actions";
import { hotkeyLabel, useHotkey } from "../../hotkeys";
import { ArrowDown, ArrowUp } from "../../icons";
import { notify, notifyError } from "../../ui/toast";
import "../branches";
import "./AuthPrompt";
import { openCloneDialog } from "./CloneDialog";
import { openPullDialog } from "./PullDialog";
import { openPushDialog, type PushDialogOptions } from "./PushDialog";
import { openRemotesDialog } from "./RemotesDialog";
import { openUpdateDialog, updateProject } from "./UpdateDialog";
import "./remote.css";

export { CloneButton, openCloneDialog } from "./CloneDialog";
export { updateProject } from "./UpdateDialog";

const fetching = new Set<string>();

/** Fetches all remotes (with --prune). */
export async function fetchAll(root: string) {
  if (fetching.has(root)) return;
  fetching.add(root);
  try {
    await RemoteService.Fetch(root, "");
    notify({ kind: "success", title: "Fetch finished" });
  } catch (err) {
    notifyError("Fetch failed", err);
  } finally {
    fetching.delete(root);
  }
}

registerAction("fetch", (root: string) => fetchAll(root));
registerAction("pull.open", (root: string) => openPullDialog(root));
registerAction("push.open", (root: string, opts?: PushDialogOptions) => openPushDialog(root, opts));
registerAction("update.project", (root: string) => openUpdateDialog(root));
// Not in the shared list, but available to other areas:
registerAction("update.run", (root: string, rebase: boolean) => updateProject(root, rebase));
registerAction("remotes.open", (root: string) => openRemotesDialog(root));
registerAction("clone.open", () => openCloneDialog());

const FetchIcon = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 2.5v7" />
    <path d="M5 6.5l3 3 3-3" />
    <path d="M3 13.5h10" />
  </svg>
);

/** Update Project, Fetch and Push buttons for the project bar, with ⌘T and ⇧⌘K. */
export function RemoteBarItems({ root, active }: { root: string; active: boolean }) {
  const [busy, setBusy] = useState(false);
  useHotkey("mod+t", () => openUpdateDialog(root), active);
  useHotkey("mod+shift+k", () => openPushDialog(root), active);
  const doFetch = async () => {
    setBusy(true);
    await fetchAll(root);
    setBusy(false);
  };
  return (
    <span className="rm-bar">
      <button className="icon-btn" title={`Update Project… (${hotkeyLabel("mod+t")})`} onClick={() => openUpdateDialog(root)}>
        <ArrowDown />
      </button>
      <button className="icon-btn" title="Fetch" disabled={busy} onClick={doFetch}>
        <FetchIcon />
      </button>
      <button className="icon-btn" title={`Push… (${hotkeyLabel("mod+shift+k")})`} onClick={() => openPushDialog(root)}>
        <ArrowUp />
      </button>
    </span>
  );
}
