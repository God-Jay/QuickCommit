import { useEffect, useRef, useState } from "react";
import { GitService } from "../../../bindings/quickcommit";
import { hasAction, runAction } from "../../actions";
import { hotkeyLabel } from "../../hotkeys";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notifyError } from "../../ui/toast";
import "./tools.css";

interface Op {
  label: string;
  action: string;
  shortcut?: string;
  /** Arguments after root; may load something first. */
  args?: (root: string) => Promise<unknown[]> | unknown[];
  group: number;
}

/** Paths of every local change, for actions that take a selection (Shelve, Rollback). */
async function allChangedPaths(root: string): Promise<string[]> {
  const snap = await GitService.Snapshot(root);
  return (snap?.changes ?? []).map((c) => c.path);
}

const OPS: Op[] = [
  { label: "Commit…", action: "commit.open", shortcut: "mod+k", group: 0 },
  { label: "Commit and Push…", action: "commitAndPush", shortcut: "alt+mod+k", group: 0 },
  { label: "Push…", action: "push.open", shortcut: "shift+mod+k", group: 0 },
  { label: "Pull…", action: "pull.open", group: 0 },
  { label: "Fetch", action: "fetch", group: 0 },
  { label: "Update Project", action: "update.project", shortcut: "mod+t", group: 0 },
  { label: "New Branch…", action: "branch.new", group: 1 },
  { label: "Branches…", action: "branches.popup", group: 1 },
  { label: "Stash Changes…", action: "stash.create", group: 2 },
  { label: "Unstash…", action: "stash.list", group: 2 },
  { label: "Shelve Changes…", action: "shelve.paths", args: async (root) => [await allChangedPaths(root)], group: 2 },
  { label: "Rollback…", action: "rollback.paths", shortcut: "alt+mod+z", args: async (root) => [await allChangedPaths(root)], group: 2 },
  { label: "Show History", action: "log.show", group: 3 },
  { label: "Annotate", action: "annotate.file", group: 3 },
  { label: "Create Patch…", action: "patch.create", args: () => [{}], group: 4 },
  { label: "Apply Patch…", action: "patch.apply", group: 4 },
  { label: "Resolve Conflicts…", action: "conflicts.open", group: 4 },
  { label: "Git Console", action: "toolwindow.show", args: () => ["console"], group: 5 },
  { label: "Settings…", action: "settings.open", group: 5 },
];

/** The ⌃V quick list of VCS operations. Only operations someone registered are shown. */
export function openVcsPopup(root: string) {
  if (document.querySelector(".vcs-popup")) return;
  return openDialog((close) => <VcsPopup root={root} close={() => close()} />);
}

function VcsPopup({ root, close }: { root: string; close: () => void }) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const ops = OPS.filter((o) => hasAction(o.action));
  const query = q.trim().toLowerCase();
  const shown = ops.filter((o) => !query || o.label.toLowerCase().includes(query));
  const cur = Math.min(index, Math.max(0, shown.length - 1));

  useEffect(() => {
    listRef.current?.querySelector(".vcs-item.active")?.scrollIntoView({ block: "nearest" });
  }, [cur]);

  const run = async (o: Op) => {
    close();
    try {
      const args = o.args ? await o.args(root) : [];
      // settings.open takes no root.
      if (o.action === "settings.open") await runAction(o.action);
      else await runAction(o.action, root, ...args);
    } catch (err) {
      notifyError(o.label.replace("…", ""), err);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((cur + 1) % Math.max(1, shown.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((cur - 1 + shown.length) % Math.max(1, shown.length));
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (shown[cur]) run(shown[cur]);
    } else if (/^[1-9]$/.test(e.key) && !q) {
      const o = shown[Number(e.key) - 1];
      if (o) {
        e.preventDefault();
        run(o);
      }
    }
  };

  return (
    <Dialog title="VCS Operations" onClose={close} width={380}>
      <div className="vcs-popup" onKeyDown={onKeyDown}>
        <input
          className="input"
          placeholder="Type to search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setIndex(0);
          }}
        />
        <div className="vcs-list" ref={listRef} role="listbox">
          {shown.length === 0 && <div className="muted small vcs-item">No matching operations</div>}
          {shown.map((o, i) => (
            <div key={o.label}>
              {i > 0 && shown[i - 1].group !== o.group && <div className="menu-sep" />}
              <div
                role="option"
                aria-selected={i === cur}
                className={`vcs-item ${i === cur ? "active" : ""}`}
                onMouseEnter={() => setIndex(i)}
                onClick={() => run(o)}
              >
                <span className="vcs-num muted">{i < 9 && !q ? i + 1 : ""}</span>
                <span className="vcs-label">{o.label}</span>
                {o.shortcut && <span className="vcs-shortcut">{hotkeyLabel(o.shortcut)}</span>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
