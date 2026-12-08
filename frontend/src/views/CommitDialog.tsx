import { useEffect } from "react";
import { Window } from "@wailsio/runtime";
import { CommitWorkspace } from "../components/CommitWorkspace";
import { baseName } from "../format";

/** The modal-style commit window (⌘K). It closes on Cancel, Esc and after a commit. */
export function CommitDialog({ root, dark }: { root: string; dark: boolean }) {
  useEffect(() => {
    Window.SetTitle(`Commit Changes — ${baseName(root)}`).catch(() => {});
  }, [root]);
  const close = () => {
    Window.Close().catch(() => {});
  };
  return <CommitWorkspace root={root} mode="dialog" active dark={dark} onClose={close} />;
}
