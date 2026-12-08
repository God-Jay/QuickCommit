// Actions owned by the history & files area (see src/actions.ts).
import { registerAction } from "../../actions";
import { openCompareBranches, openRevisionDiffDialog, type RevisionPair } from "./dialogs";
import { showInViewer } from "./store";

function show(root: string, path: string, line: unknown, annotate: boolean) {
  if (!root || typeof path !== "string" || !path) return;
  const n = typeof line === "number" && line > 0 ? Math.floor(line) : undefined;
  showInViewer(root, path, { line: n, annotate });
}

/** file.open (root, path, line?): the read-only viewer, revealing the line. */
registerAction("file.open", (root: string, path: string, line?: number) => show(root, path, line, false));

/** annotate.file (root, path, line?): the viewer with annotations on. */
registerAction("annotate.file", (root: string, path: string, line?: number) => show(root, path, line, true));

/** diff.revisions (root, {path, oldPath?, from, to}): a dialog with the diff of one file. */
registerAction("diff.revisions", (root: string, p: RevisionPair) => openRevisionDiffDialog(root, p));

/** compare.branches (root, a?, b?): the Compare Branches dialog (not in the shared list yet). */
registerAction("compare.branches", (root: string, a?: string, b?: string) => openCompareBranches(root, a, b));
