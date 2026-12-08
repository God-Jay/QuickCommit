import type { BranchInfo } from "../../bindings/quickcommit/internal/git/models";
import { branchName } from "../format";
import { BranchIcon } from "../icons";

/** Branch name with ahead/behind counts against its upstream. */
export function BranchStatus({ branch, compact = false }: { branch: BranchInfo; compact?: boolean }) {
  const upstreamTitle = branch.upstream
    ? `${branch.upstream}: ${branch.ahead} ahead, ${branch.behind} behind`
    : "No upstream branch";
  return (
    <span className="branch-status" title={upstreamTitle}>
      <BranchIcon />
      <span className="branch-name">{branchName(branch)}</span>
      {branch.upstream ? (
        <>
          {branch.ahead > 0 && <span className="ahead">↑{branch.ahead}</span>}
          {branch.behind > 0 && <span className="behind">↓{branch.behind}</span>}
          {!compact && branch.ahead === 0 && branch.behind === 0 && <span className="synced">✓</span>}
        </>
      ) : (
        !compact && <span className="no-upstream">no upstream</span>
      )}
    </span>
  );
}
