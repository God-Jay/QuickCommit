import { BranchService } from "../../../bindings/quickcommit";
import type { BranchEntry, BranchList, IntegrateResult, TagEntry } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { notify } from "../../ui/toast";

export const short = (hash: string) => hash.slice(0, 8);

/** Opens the conflict resolver when one is available, else explains what to do. */
export function showConflicts(root: string, title: string, message: string) {
  if (hasAction("conflicts.open")) {
    notify({ kind: "error", title, message, actions: [{ label: "Resolve…", onClick: () => runAction("conflicts.open", root) }] });
    runAction("conflicts.open", root);
  } else {
    notify({ kind: "error", title, message: `${message}\nResolve the conflicts in your editor, then commit or continue.` });
  }
}

/** Reports a merge, rebase or pull. Returns true when it completed. */
export function reportIntegrate(root: string, res: IntegrateResult | null, what: string): boolean {
  if (!res) return false;
  switch (res.status) {
    case "ok":
      notify({ kind: "success", title: `${what} finished`, message: res.output || undefined });
      return true;
    case "upToDate":
      notify({ kind: "info", title: "Already up to date", message: what });
      return true;
    case "conflicts":
      showConflicts(root, `${what}: conflicts`, "Some files have conflicts.");
      return false;
    case "localChanges":
      notify({
        kind: "error",
        title: `${what} was not started`,
        message: `Local changes would be overwritten:\n${(res.files ?? []).join("\n")}\nCommit, stash or roll them back first.`,
      });
      return false;
  }
  notify({ kind: "info", title: what, message: res.output });
  return true;
}

/** The branch list with every slice present (Go nil slices arrive as null). */
export type Branches = Omit<BranchList, "local" | "remote" | "tags" | "remotes" | "recent" | "favorites"> & {
  local: BranchEntry[];
  remote: BranchEntry[];
  tags: TagEntry[];
  remotes: string[];
  recent: string[];
  favorites: string[];
};

export async function loadBranches(root: string): Promise<Branches> {
  const l = await BranchService.List(root);
  if (!l) throw new Error("No branch information");
  return { ...l, local: l.local ?? [], remote: l.remote ?? [], tags: l.tags ?? [], remotes: l.remotes ?? [], recent: l.recent ?? [], favorites: l.favorites ?? [] };
}
