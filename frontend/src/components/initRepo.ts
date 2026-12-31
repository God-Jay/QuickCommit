import { ProjectService } from "../../bindings/quickcommit";
import { baseName, shortPath } from "../format";
import { confirm } from "../ui/confirm";
import { notifyError } from "../ui/toast";

/**
 * Offers to make a folder that isn't a Git repository one, and adds it as a
 * project. Resolves its root, or "" when the user declines or it fails.
 */
export async function offerInit(dir: string): Promise<string> {
  const ok = await confirm({
    title: "Initialize Git Repository",
    message: `“${baseName(dir)}” is not a Git repository yet. Create one in this folder? Your files are not changed.`,
    details: [shortPath(dir)],
    confirmLabel: "Initialize",
  });
  if (!ok) return "";
  try {
    return await ProjectService.Init(dir);
  } catch (err) {
    notifyError("Could not create the repository", err);
    return "";
  }
}
