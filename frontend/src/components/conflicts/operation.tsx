import { ConflictService, type ProjectSummary } from "../../../bindings/quickcommit";
import { runAction } from "../../actions";
import { STATE_LABEL } from "../../format";
import { confirm, prompt } from "../../ui/confirm";
import { notify, notifyError } from "../../ui/toast";
import "./conflicts.css";

/** States the banner handles (bisect is not one of them). */
export const OP_NAME: Record<string, string> = {
  merging: "Merge",
  rebasing: "Rebase",
  "cherry-picking": "Cherry-Pick",
  reverting: "Revert",
};

/** Continues the operation in progress; a merge asks for its commit message first. */
export async function continueOperation(root: string, state: string): Promise<boolean> {
  let message = "";
  if (state === "merging") {
    let prepared = "";
    try {
      prepared = await ConflictService.MergeMessage(root);
    } catch {
      // fall back to an empty message box
    }
    const m = await prompt({
      title: "Commit Merge",
      label: "Commit message",
      initial: prepared,
      multiline: true,
      confirmLabel: "Commit",
      validate: (v) => (v.trim() ? null : "Enter a commit message"),
    });
    if (m === null) return false;
    message = m;
  }
  try {
    await ConflictService.Continue(root, message);
    return true;
  } catch (err) {
    notifyError(`Continue ${OP_NAME[state] ?? ""} failed`, err);
    return false;
  }
}

async function abort(root: string, state: string) {
  const name = OP_NAME[state] ?? "operation";
  const ok = await confirm({
    title: `Abort ${name}`,
    message: `Abort the ${name.toLowerCase()} in progress? The branch and working tree go back to how they were before it started; conflict resolutions made so far are lost.`,
    confirmLabel: `Abort ${name}`,
    danger: true,
  });
  if (!ok) return;
  try {
    await ConflictService.Abort(root);
    notify({ kind: "info", title: `${name} aborted` });
  } catch (err) {
    notifyError(`Abort ${name} failed`, err);
  }
}

async function skip(root: string, state: string) {
  const ok = await confirm({
    title: "Skip Commit",
    message: "Skip the commit the operation stopped at? Its changes are left out.",
    confirmLabel: "Skip",
    danger: true,
  });
  if (!ok) return;
  try {
    await ConflictService.Skip(root);
  } catch (err) {
    notifyError(`Skip failed (${OP_NAME[state] ?? state})`, err);
  }
}

/** The strip under the project bar while a merge, rebase, cherry-pick or revert is in progress. */
export function OperationBanner({ root, project }: { root: string; project: ProjectSummary }) {
  const state = project.state as string;
  if (!OP_NAME[state]) return null;
  const conflicts = project.conflicts;
  const canSkip = state === "rebasing" || state === "cherry-picking";
  return (
    <div className="op-banner" role="status">
      <strong>{STATE_LABEL[state] ?? state} in progress</strong>
      <span className="muted">
        {conflicts > 0 ? `${conflicts} conflicted file${conflicts === 1 ? "" : "s"}` : "No conflicts left"}
      </span>
      <span className="spacer" />
      {conflicts > 0 && (
        <button className="primary" onClick={() => runAction("conflicts.open", root)}>
          Resolve Conflicts…
        </button>
      )}
      <button disabled={conflicts > 0} title={conflicts > 0 ? "Resolve the conflicts first" : undefined} onClick={() => continueOperation(root, state)}>
        Continue
      </button>
      {canSkip && <button onClick={() => skip(root, state)}>Skip</button>}
      <button onClick={() => abort(root, state)}>Abort</button>
    </div>
  );
}
