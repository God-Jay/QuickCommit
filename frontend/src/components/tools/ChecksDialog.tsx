import { SettingsService, ToolsService } from "../../../bindings/quickcommit";
import type { Problem, Result } from "../../../bindings/quickcommit/internal/checks/models";
import type { Checks } from "../../../bindings/quickcommit/internal/settings/models";
import { hasAction, runAction } from "../../actions";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify } from "../../ui/toast";
import { errorMessage } from "../../util";
import "./tools.css";

const enabled = (c: Checks | null | undefined) => !!c && (c.gofmt || c.goimports || c.golangciLint || (c.goTest ?? "").trim() !== "");

/**
 * Runs the enabled before-commit checks on the files to commit. Resolves
 * true to go ahead with the commit: no check enabled, nothing found, or the
 * user chose Commit Anyway.
 */
export async function beforeCommit(root: string, paths: string[]): Promise<boolean> {
  let settings;
  try {
    settings = await SettingsService.Get();
  } catch {
    return true;
  }
  if (!enabled(settings?.checks)) return true;
  if (!paths.some((p) => p.endsWith(".go"))) return true;

  let res: Result | null;
  try {
    res = await ToolsService.RunChecks(root, paths);
  } catch (err) {
    const msg = errorMessage(err);
    if (/cancel/i.test(msg)) return false;
    return (await openDialog<boolean>((close) => <ChecksError message={msg} close={close} />)) === true;
  }
  const problems = res?.problems ?? [];
  const skipped = res?.skipped ?? [];
  if (skipped.length > 0) notify({ kind: "info", title: "Some checks were skipped", message: `Not installed: ${skipped.join(", ")}` });
  if (problems.length === 0) return true;
  return (await openDialog<boolean>((close) => <ProblemsDialog root={root} problems={problems} close={close} />)) === true;
}

function ChecksError({ message, close }: { message: string; close: (v?: boolean) => void }) {
  return (
    <Dialog
      title="Before-Commit Checks"
      onClose={() => close(false)}
      footer={
        <>
          <button onClick={() => close(false)}>Cancel</button>
          <button className="primary" onClick={() => close(true)}>
            Commit Anyway
          </button>
        </>
      }
    >
      <p className="dialog-message">The checks could not run:</p>
      <pre className="patch-preview">{message}</pre>
    </Dialog>
  );
}

function ProblemsDialog({ root, problems, close }: { root: string; problems: Problem[]; close: (v?: boolean) => void }) {
  const canOpen = hasAction("file.open");
  const byCheck = new Map<string, Problem[]>();
  for (const p of problems) byCheck.set(p.check, [...(byCheck.get(p.check) ?? []), p]);
  const review = (p: Problem) => {
    if (!p.path || !canOpen) return;
    close(false);
    runAction("file.open", root, p.path, p.line || undefined);
  };
  return (
    <Dialog
      title="Before-Commit Checks"
      onClose={() => close(false)}
      width={720}
      footer={
        <>
          <button onClick={() => close(false)} data-autofocus>
            Review
          </button>
          <button className="primary danger" onClick={() => close(true)}>
            Commit Anyway
          </button>
        </>
      }
    >
      <p className="dialog-message">
        {problems.length} problem{problems.length === 1 ? "" : "s"} found in the files to commit.
      </p>
      <div className="checks-list">
        {[...byCheck].map(([check, list]) => (
          <section key={check}>
            <h3 className="checks-title">
              {check} <span className="muted small">{list.length}</span>
            </h3>
            {list.map((p, i) => (
              <div key={i} className={`checks-item ${p.path && canOpen ? "link" : ""}`} onClick={() => review(p)} title={p.path && canOpen ? "Open the file" : undefined}>
                {p.path && (
                  <span className="checks-path">
                    {p.path}
                    {p.line ? `:${p.line}` : ""}
                  </span>
                )}
                <pre className="checks-msg">{p.message}</pre>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
