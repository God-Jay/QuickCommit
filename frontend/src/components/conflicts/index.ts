// Conflict resolution (M3.3): the conflicts dialog, the merge tool and the
// operation banner. Importing this module registers conflicts.open.
import { registerAction } from "../../actions";
import { openConflicts } from "./ConflictsDialog";

registerAction("conflicts.open", (root: string) => openConflicts(root));

export { OperationBanner } from "./operation";
export { openConflicts } from "./ConflictsDialog";
export { openMergeTool } from "./MergeTool";
