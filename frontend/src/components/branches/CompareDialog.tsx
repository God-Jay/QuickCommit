import { useEffect, useState } from "react";
import { BranchService } from "../../../bindings/quickcommit";
import type { BranchComparison, Change, CommitInfo } from "../../../bindings/quickcommit/internal/git/models";
import { Dialog, openDialog } from "../../ui/Dialog";
import { errorMessage, usePrefersDark } from "../../util";
import { WORKTREE } from "../RevisionDiff";
import { CommitRow, FilesDiff } from "./FilesDiff";
import "./branches.css";

/** Compare with Current: commits only on each side, and the files that differ. */
export function openCompareDialog(root: string, base: string, other: string) {
  return openDialog<void>((close) => <CompareDialog root={root} base={base} other={other} close={close} />);
}

/** Show Diff with Working Tree: the files on disk against ref. */
export function openWorktreeDiffDialog(root: string, ref: string) {
  return openDialog<void>((close) => <WorktreeDiffDialog root={root} refName={ref} close={close} />);
}

function CompareDialog({ root, base, other, close }: { root: string; base: string; other: string; close: () => void }) {
  const dark = usePrefersDark();
  const [cmp, setCmp] = useState<BranchComparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"commits" | "files">("commits");
  const [commit, setCommit] = useState<CommitInfo | null>(null);
  const [commitFiles, setCommitFiles] = useState<Change[]>([]);

  useEffect(() => {
    BranchService.Compare(root, base, other)
      .then((c) => {
        setCmp(c);
        const first = c?.onlyInOther?.[0] ?? c?.onlyInBase?.[0] ?? null;
        setCommit(first);
        if (!first) setTab("files");
      })
      .catch((err) => setError(errorMessage(err)));
  }, [root, base, other]);

  useEffect(() => {
    if (!commit) return setCommitFiles([]);
    let stale = false;
    BranchService.Changes(root, commit.parents?.[0] ?? "", commit.hash)
      .then((f) => !stale && setCommitFiles(f ?? []))
      .catch(() => !stale && setCommitFiles([]));
    return () => {
      stale = true;
    };
  }, [root, commit]);

  const section = (title: string, list: CommitInfo[]) => (
    <>
      <div className="bp-section">
        {title} <span className="bp-dim">{list.length}</span>
      </div>
      {list.length === 0 && <div className="bp-empty">No commits</div>}
      {list.map((c) => (
        <CommitRow key={c.hash} commit={c} selected={commit?.hash === c.hash} onClick={() => setCommit(c)} />
      ))}
    </>
  );

  return (
    <Dialog title={`Compare ${other} with ${base}`} onClose={close} large>
      <div className="bp-compare">
        <div className="bp-tabs">
          <button className={tab === "commits" ? "active" : ""} onClick={() => setTab("commits")}>
            Commits
          </button>
          <button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>
            Files{cmp ? ` (${cmp.files?.length ?? 0})` : ""}
          </button>
        </div>
        {error && <div className="bp-empty error-text">{error}</div>}
        {!cmp && !error && <div className="bp-empty">Loading…</div>}
        {cmp && tab === "commits" && (
          <div className="bp-commits-split">
            <div className="bp-commit-lists">
              {section(`In ${other}, not in ${base}`, cmp.onlyInOther ?? [])}
              {section(`In ${base}, not in ${other}`, cmp.onlyInBase ?? [])}
            </div>
            <div className="bp-commit-files">
              {commit ? (
                <FilesDiff root={root} files={commitFiles} from={commit.parents?.[0] ?? ""} to={commit.hash} dark={dark} />
              ) : (
                <div className="bp-empty">The branches point at the same commits.</div>
              )}
            </div>
          </div>
        )}
        {cmp && tab === "files" && <FilesDiff root={root} files={cmp.files ?? []} from={base} to={other} dark={dark} empty="No differences" />}
      </div>
    </Dialog>
  );
}

function WorktreeDiffDialog({ root, refName, close }: { root: string; refName: string; close: () => void }) {
  const dark = usePrefersDark();
  const [files, setFiles] = useState<Change[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    BranchService.Changes(root, refName, WORKTREE)
      .then((f) => setFiles(f ?? []))
      .catch((err) => setError(errorMessage(err)));
  }, [root, refName]);
  return (
    <Dialog title={`Working tree compared with ${refName}`} onClose={close} large>
      <div className="bp-compare">
        {error && <div className="bp-empty error-text">{error}</div>}
        {!files && !error && <div className="bp-empty">Loading…</div>}
        {files && <FilesDiff root={root} files={files} from={refName} to={WORKTREE} dark={dark} empty="The working tree matches this revision" />}
      </div>
    </Dialog>
  );
}
