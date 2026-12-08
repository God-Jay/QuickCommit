import { useEffect, useRef } from "react";
import { runAction } from "../../actions";
import { hotkeyLabel, matchHotkey } from "../../hotkeys";
import { More } from "../../icons";
import { showContextMenu } from "../../ui/ContextMenu";
import { isMac } from "../../util";
import { openVcsPopup } from "./VcsPopup";
import { openWorktrees } from "./WorktreesDialog";

/** ⌃V on macOS; Alt+` elsewhere, where Ctrl+V is paste. */
export const VCS_POPUP_KEY = isMac ? "ctrl+v" : "alt+`";

function typingInto(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || el.closest("input, textarea, select, .monaco-editor") !== null;
}

/**
 * The VCS operations shortcut, for the visible project tab only. Not
 * useHotkey: a shortcut that is a text-editing key must be left alone
 * while the focus is in a text field.
 */
function useVcsPopupKey(root: string, active: boolean) {
  const rootRef = useRef(root);
  rootRef.current = root;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".dialog-backdrop") || typingInto(e.target)) return;
      if (matchHotkey(VCS_POPUP_KEY, e)) {
        e.preventDefault();
        openVcsPopup(rootRef.current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}

/** The "⋯" button on the project bar: stash, patches, worktrees, console, settings. */
export function MoreMenu({ root, active }: { root: string; active: boolean }) {
  useVcsPopupKey(root, active);
  return (
    <button
      className="icon-btn"
      title="More Git tools"
      aria-label="More Git tools"
      onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        showContextMenu({ clientX: r.right - 220, clientY: r.bottom + 4 }, [
          { label: "VCS Operations…", shortcut: hotkeyLabel(VCS_POPUP_KEY), onClick: () => openVcsPopup(root) },
          { separator: true },
          { label: "Stash Changes…", onClick: () => runAction("stash.create", root) },
          { label: "Unstash…", onClick: () => runAction("stash.list", root) },
          { label: "Apply Patch…", onClick: () => runAction("patch.apply", root) },
          { label: "Worktrees…", onClick: () => openWorktrees(root) },
          { label: "Git Console", onClick: () => runAction("toolwindow.show", root, "console") },
          { separator: true },
          { label: "Settings…", onClick: () => runAction("settings.open") },
        ]);
      }}
    >
      <More />
    </button>
  );
}
