import { useState } from "react";
import { ToolsService } from "../../../bindings/quickcommit";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import "./tools.css";

/** Stash Changes…: message, keep index, include untracked. Resolves true when something was stashed. */
export async function openStashCreate(root: string): Promise<boolean> {
  return (await openDialog<boolean>((close) => <StashDialog root={root} close={close} />)) === true;
}

function StashDialog({ root, close }: { root: string; close: (v?: boolean) => void }) {
  const [message, setMessage] = useState("");
  const [keepIndex, setKeepIndex] = useState(false);
  const [untracked, setUntracked] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const made = await ToolsService.StashCreate(root, { message, keepIndex, includeUntracked: untracked });
      if (!made) {
        notify({ kind: "info", title: "No local changes to stash" });
        close(false);
        return;
      }
      notify({ kind: "success", title: "Changes stashed", message: message.trim() || undefined });
      close(true);
    } catch (err) {
      notifyError("Stash failed", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Stash Changes"
      onClose={() => close(false)}
      width={460}
      footer={
        <>
          <button onClick={() => close(false)}>Cancel</button>
          <button className="primary" disabled={busy} onClick={submit}>
            Create Stash
          </button>
        </>
      }
    >
      <label className="field">
        <span>Message</span>
        <input
          className="input"
          value={message}
          placeholder="Optional description"
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
        />
      </label>
      <label className="toggle">
        <input type="checkbox" checked={keepIndex} onChange={(e) => setKeepIndex(e.target.checked)} /> Keep index
        <span className="muted small">(staged changes stay in the working tree)</span>
      </label>
      <label className="toggle">
        <input type="checkbox" checked={untracked} onChange={(e) => setUntracked(e.target.checked)} /> Include untracked files
      </label>
    </Dialog>
  );
}
