// Stash, patches, VCS popup, git console, worktrees, settings and the
// before-commit checks (M5, M1.6). Importing this module registers the
// actions this area owns (see actions.ts).
import { Events } from "@wailsio/runtime";
import { AutofetchFailed } from "../../../bindings/events";
import { hasAction, registerAction, runAction } from "../../actions";
import { notify } from "../../ui/toast";
import { beforeCommit } from "./ChecksDialog";
import { openApplyPatch, openCreatePatch, type PatchOpts } from "./PatchDialogs";
import { openSettings } from "./SettingsDialog";
import { openStashCreate } from "./StashDialog";
import { openVcsPopup } from "./VcsPopup";
import { openWorktrees } from "./WorktreesDialog";

registerAction("stash.create", (root: string) => openStashCreate(root));
registerAction("stash.list", (root: string) => {
  // The tab may not be open yet: open it, then show the tool window once it is mounted.
  if (hasAction("project.open")) runAction("project.open", root);
  setTimeout(() => runAction("toolwindow.show", root, "stash"), 50);
});
registerAction("patch.create", (root: string, opts?: PatchOpts) => openCreatePatch(root, opts ?? {}));
registerAction("patch.apply", (root: string) => openApplyPatch(root));
registerAction("vcs.popup", (root: string) => openVcsPopup(root));
registerAction("settings.open", () => openSettings());
registerAction("worktrees.open", (root: string) => openWorktrees(root));
registerAction("checks.beforeCommit", (root: string, paths: string[]) => beforeCommit(root, paths ?? []));

// Background fetch failures: one toast per failure streak, in the main window only.
if (document.documentElement.dataset.view === "main") {
  Events.On(AutofetchFailed, (ev) => {
    const d = ev.data;
    if (!d) return;
    notify({
      kind: "error",
      title: `Auto-fetch failed for ${d.name || d.root}`,
      message: d.error,
      actions: [{ label: "Settings…", onClick: () => openSettings() }],
    });
  });
}

export { ConsoleWindow } from "./ConsoleWindow";
export { GearIcon, ConsoleIcon, StashIcon } from "./icons";
export { MoreMenu } from "./MoreMenu";
export { openWorktrees };
export { StashWindow } from "./StashWindow";
export { openSettings };
