import { useEffect, useState } from "react";
import { BranchService } from "../../../bindings/quickcommit";
import { confirm } from "../../ui/confirm";
import { Dialog, openDialog } from "../../ui/Dialog";
import { createBranch } from "./checkout";
import { loadBranches } from "./common";
import "./branches.css";

/** Suggests a local name for a new branch started from a remote branch. */
function suggestName(startPoint: string, remotes: string[]): string {
  for (const r of [...remotes].sort((a, b) => b.length - a.length)) {
    if (startPoint.startsWith(r + "/")) return startPoint.slice(r.length + 1);
  }
  return "";
}

/** New Branch dialog. startPoint defaults to the current branch (HEAD). */
export async function openNewBranchDialog(root: string, startPoint?: string) {
  const list = await loadBranches(root).catch(() => null);
  const from = startPoint || list?.head || "HEAD";
  await openDialog<void>((close) => <NewBranchDialog root={root} startPoint={from} initialName={suggestName(from, list?.remotes ?? [])} close={close} />);
}

function NewBranchDialog({ root, startPoint: initialStart, initialName, close }: { root: string; startPoint: string; initialName: string; close: () => void }) {
  const [name, setName] = useState(initialName);
  const [start, setStart] = useState(initialStart);
  const [doCheckout, setDoCheckout] = useState(true);
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exists, setExists] = useState(false);
  const [busy, setBusy] = useState(false);

  // Validate with git itself (check-ref-format), debounced.
  useEffect(() => {
    let stale = false;
    const t = setTimeout(async () => {
      if (!name.trim()) {
        setError(null);
        setExists(false);
        return;
      }
      const [msg, ex] = await Promise.all([BranchService.ValidateBranchName(root, name), BranchService.RefExists(root, `refs/heads/${name}`)]).catch(
        () => ["", false] as [string, boolean],
      );
      if (stale) return;
      setError(msg || null);
      setExists(ex);
      if (!ex) setOverwrite(false);
    }, 150);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [root, name]);

  const blocked = !name.trim() || !!error || (exists && !overwrite) || !start.trim() || busy;

  const submit = async () => {
    if (blocked) return;
    if (overwrite && exists) {
      const ok = await confirm({
        title: "Overwrite Branch",
        message: `Branch '${name}' already exists. Reset it to ${start}? Commits that are only on the old '${name}' will no longer be on any branch.`,
        confirmLabel: "Overwrite",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    const done = await createBranch(root, name.trim(), start.trim(), doCheckout, overwrite && exists);
    setBusy(false);
    if (done) close();
  };

  return (
    <Dialog
      title="Create New Branch"
      onClose={close}
      width={460}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className={`primary ${overwrite && exists ? "danger" : ""}`} disabled={blocked} onClick={submit}>
            Create
          </button>
        </>
      }
    >
      <label className="field">
        <span>New branch name</span>
        <input
          className="input"
          value={name}
          autoFocus
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
        />
      </label>
      {error && <p className="error-text small">{error}</p>}
      {exists && !error && <p className="bp-warn small">Branch '{name}' already exists.</p>}
      <label className="field">
        <span>Start from</span>
        <input className="input" value={start} spellCheck={false} onChange={(e) => setStart(e.target.value)} />
      </label>
      <label className="field-row">
        <input type="checkbox" checked={doCheckout} onChange={(e) => setDoCheckout(e.target.checked)} />
        Checkout branch
      </label>
      {exists && (
        <label className="field-row">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          Overwrite existing branch
        </label>
      )}
    </Dialog>
  );
}
