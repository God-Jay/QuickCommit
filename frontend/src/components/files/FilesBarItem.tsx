import { hotkeyLabel, useHotkey } from "../../hotkeys";
import { showContextMenu } from "../../ui/ContextMenu";
import { openCompareBranches } from "./dialogs";
import { openFindInFiles } from "./FindInFiles";
import { SearchIcon } from "./icons";
import { openGoToFile, openRecentFiles } from "./QuickOpen";
import { viewerSelection } from "./store";
import "./actions";

/**
 * Lives in the project bar, so the file shortcuts work whichever tool
 * window is showing: ⇧⌘O Go to File, ⌘E Recent Files, ⇧⌘F Find in Files.
 */
export function FilesBarItem({ root, active }: { root: string; active: boolean }) {
  useHotkey("mod+shift+o", () => openGoToFile(root), active);
  useHotkey("mod+e", () => openRecentFiles(root), active);
  useHotkey("mod+shift+f", () => openFindInFiles(root, selectedText(root)), active);
  return (
    <button
      className="icon-btn"
      title="Files: Go to File, Recent Files, Find in Files, Compare Branches"
      onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        showContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, [
          { label: "Go to File…", shortcut: hotkeyLabel("mod+shift+o"), onClick: () => openGoToFile(root) },
          { label: "Recent Files…", shortcut: hotkeyLabel("mod+e"), onClick: () => openRecentFiles(root) },
          { label: "Find in Files…", shortcut: hotkeyLabel("mod+shift+f"), onClick: () => openFindInFiles(root) },
          { separator: true },
          { label: "Compare Branches…", onClick: () => openCompareBranches(root) },
        ]);
      }}
    >
      <SearchIcon />
    </button>
  );
}

/** Text selected in the viewer to seed Find in Files; one line at most. */
function selectedText(root: string): string | undefined {
  const s = viewerSelection.get(root)?.() || window.getSelection()?.toString() || "";
  return s && !s.includes("\n") && s.length < 200 ? s : undefined;
}
