import { useEffect, useMemo, useState } from "react";
import { RemoteService } from "../../../bindings/quickcommit";
import { loadBranches, type Branches } from "../branches/common";
import { getSettings } from "../../settings";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { reportIntegrate } from "../branches";
import "./remote.css";

export async function openPullDialog(root: string) {
  let list: Branches | null;
  try {
    list = await loadBranches(root);
  } catch (err) {
    notifyError("Cannot pull", err);
    return;
  }
  if (!list) return;
  if (!list.head) {
    notify({ kind: "error", title: "Cannot pull", message: "HEAD is detached. Check out a branch first." });
    return;
  }
  if ((list.remotes ?? []).length === 0) {
    notify({ kind: "error", title: "No remotes", message: "Add a remote first (branch popup → Manage Remotes…)." });
    return;
  }
  const rebase = (await getSettings()).updateMethod === "rebase";
  await openDialog<void>((close) => <PullDialog root={root} list={list!} defaultRebase={rebase} close={close} />);
}

function PullDialog({ root, list, defaultRebase, close }: { root: string; list: Branches; defaultRebase: boolean; close: () => void }) {
  const current = list.local.find((b) => b.name === list.head);
  const upstream = current?.upstream ? list.remote.find((b) => b.name === current.upstream) : undefined;
  const [remote, setRemote] = useState(upstream?.remote ?? (list.remotes.includes("origin") ? "origin" : list.remotes[0]));
  const branches = useMemo(() => list.remote.filter((b) => b.remote === remote), [list, remote]);
  const [branch, setBranch] = useState(upstream?.short ?? list.head);
  const [rebase, setRebase] = useState(defaultRebase);
  const [ffOnly, setFFOnly] = useState(false);
  const [noCommit, setNoCommit] = useState(false);
  const [squash, setSquash] = useState(false);

  useEffect(() => {
    if (branches.length && !branches.some((b) => b.short === branch)) setBranch(branches.find((b) => b.short === list.head)?.short ?? branches[0].short);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote]);

  const submit = async () => {
    if (!branch.trim()) return;
    close();
    try {
      const res = await RemoteService.Pull(root, { remote, branch: branch.trim(), rebase, ffOnly, noCommit: noCommit && !rebase, squash: squash && !rebase });
      reportIntegrate(root, res, `Pull of ${remote}/${branch.trim()}`);
    } catch (err) {
      notifyError("Pull failed", err);
    }
  };

  return (
    <Dialog
      title={`Pull to ${list.head}`}
      onClose={close}
      width={480}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!branch.trim()} onClick={submit}>
            Pull
          </button>
        </>
      }
    >
      <div className="rm-grid">
        <label className="field">
          <span>Remote</span>
          <select className="input" value={remote} onChange={(e) => setRemote(e.target.value)}>
            {list.remotes.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Branch</span>
          <input className="input" list="rm-pull-branches" value={branch} spellCheck={false} onChange={(e) => setBranch(e.target.value)} />
          <datalist id="rm-pull-branches">
            {branches.map((b) => (
              <option key={b.ref} value={b.short} />
            ))}
          </datalist>
        </label>
      </div>
      <div className="bp-options">
        <label className="field-row" title="Rebase the current branch on top of the pulled branch">
          <input type="checkbox" checked={rebase} onChange={(e) => setRebase(e.target.checked)} />
          --rebase
        </label>
        <label className="field-row" title="Only fast-forward; fail otherwise">
          <input type="checkbox" checked={ffOnly} onChange={(e) => setFFOnly(e.target.checked)} />
          --ff-only
        </label>
        <label className="field-row" title="Merge, but stop before committing">
          <input type="checkbox" checked={noCommit && !rebase} disabled={rebase} onChange={(e) => setNoCommit(e.target.checked)} />
          --no-commit
        </label>
        <label className="field-row" title="Apply the changes without a merge commit">
          <input type="checkbox" checked={squash && !rebase} disabled={rebase} onChange={(e) => setSquash(e.target.checked)} />
          --squash
        </label>
      </div>
    </Dialog>
  );
}
