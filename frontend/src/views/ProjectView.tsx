import { useCallback, useEffect, useRef, useState } from "react";
import { GitService, WindowService, type ProjectSummary } from "../../bindings/quickcommit";
import { BranchStatus } from "../components/BranchStatus";
import { hasAction, registerAction, runAction } from "../actions";
import { projectBanners, projectBarItems, toolWindows, type ProjectContext, type ToolWindowDef } from "../extensions";
import { hotkeyLabel, useHotkey } from "../hotkeys";
import { OpsStrip } from "../ui/OpsStrip";
import { shortPath, STATE_LABEL } from "../format";
import { BranchIcon } from "../icons";
import type { BranchRef } from "../../bindings/quickcommit/internal/git/models";
import { usePersistentState } from "../util";

interface Props {
  project: ProjectSummary;
  active: boolean;
  dark: boolean;
}

/**
 * One project tab, laid out like an IDE: tool window buttons on the left
 * edge, the active left tool window in the middle (Commit: changes + diff),
 * and the active bottom tool window (Git: Log) along the bottom. The tool
 * windows themselves come from extensions.tsx.
 */
export function ProjectView({ project, active, dark }: Props) {
  const root = project.root;
  const [leftTool, setLeftTool] = usePersistentState<string | null>(`qc.leftTool:${root}`, "commit");
  const [bottomTool, setBottomTool] = usePersistentState<string | null>(`qc.bottomTool:${root}`, "git");
  const [gitHeight, setGitHeight] = usePersistentState("qc.gitHeight", 260);
  const [branchOpen, setBranchOpen] = useState(false);
  const ctx: ProjectContext = { root, project, active, dark };

  const left = toolWindows.filter((t) => t.side === "left");
  const bottom = toolWindows.filter((t) => t.side === "bottom");
  const leftDef = left.find((t) => t.id === leftTool);
  const bottomDef = bottom.find((t) => t.id === bottomTool);

  const toggle = useCallback(
    (id: string, show?: boolean) => {
      const def = toolWindows.find((t) => t.id === id);
      if (!def) return;
      if (def.side === "left") setLeftTool(show ?? leftTool !== id ? id : null);
      else setBottomTool(show ?? bottomTool !== id ? id : null);
    },
    [leftTool, bottomTool, setLeftTool, setBottomTool],
  );

  // toolwindow.show(root, id) from other features, e.g. "show this commit in the Log".
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    const prev = toolWindowOpeners.get(root);
    toolWindowOpeners.set(root, (id) => toggleRef.current(id, true));
    return () => {
      if (prev) toolWindowOpeners.set(root, prev);
      else toolWindowOpeners.delete(root);
    };
  }, [root]);

  useHotkey("mod+k", () => WindowService.OpenCommitDialog(root), active);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = gitHeight;
    const move = (ev: MouseEvent) => setGitHeight(Math.max(120, Math.min(window.innerHeight - 260, startH - (ev.clientY - startY))));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-v");
    };
    document.body.classList.add("resizing-v");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div className="project-view">
      <header className="project-bar">
        <div className="branch-widget">
          <button className="branch-button" onClick={() => (hasAction("branches.popup") ? runAction("branches.popup", root) : setBranchOpen(!branchOpen))} title="Branches">
            <BranchStatus branch={project.branch} />
            <span className="caret">▾</span>
          </button>
          {branchOpen && <BranchPopup project={project} onClose={() => setBranchOpen(false)} />}
        </div>
        {project.state && <span className="state-badge">{STATE_LABEL[project.state] ?? project.state} in progress</span>}
        <span className="spacer" />
        <span className="muted project-path" title={root}>
          {shortPath(root)}
        </span>
        {projectBarItems.map((item) => (
          <span key={item.id} className="bar-item">
            {item.render(ctx)}
          </span>
        ))}
        <button onClick={() => WindowService.OpenCommitDialog(root)} title={`Open the commit window (${hotkeyLabel("mod+k")})`}>
          Commit…
        </button>
      </header>
      {projectBanners.map((b) => (
        <div key={b.id}>{b.render(ctx)}</div>
      ))}
      <OpsStrip root={root} />

      <div className="project-body">
        <nav className="stripe" aria-label="Tool windows">
          {left.map((t) => (
            <ToolButton key={t.id} def={t} activeId={leftTool} active={active} onToggle={toggle} />
          ))}
          <span className="spacer" />
          {bottom.map((t) => (
            <ToolButton key={t.id} def={t} activeId={bottomTool} active={active} onToggle={toggle} />
          ))}
        </nav>

        <div className="project-content">
          <div className="upper">
            {leftDef ? leftDef.render({ ...ctx, visible: true }) : <div className="empty placeholder">Open a tool window from the left edge.</div>}
          </div>
          {bottomDef && (
            <>
              <div className="splitter-h" onMouseDown={startResize} />
              <div className="git-tool" style={{ height: gitHeight }}>
                {bottomDef.render({ ...ctx, visible: true })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Per-project tool window openers, for the toolwindow.show action. */
const toolWindowOpeners = new Map<string, (id: string) => void>();
registerAction("toolwindow.show", (root: string, id: string) => toolWindowOpeners.get(root)?.(id));

function ToolButton({ def, activeId, active, onToggle }: { def: ToolWindowDef; activeId: string | null; active: boolean; onToggle: (id: string) => void }) {
  useHotkey(def.hotkey, () => onToggle(def.id), active);
  const label = def.hotkey ? `${def.title} (${hotkeyLabel(def.hotkey)})` : def.title;
  return (
    <button className={`stripe-btn ${activeId === def.id ? "active" : ""}`} title={label} aria-pressed={activeId === def.id} onClick={() => onToggle(def.id)}>
      {def.icon}
    </button>
  );
}

/** Read-only for now: local and remote branches and how HEAD relates to its upstream. Branch actions are next. */
function BranchPopup({ project, onClose }: { project: ProjectSummary; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [branches, setBranches] = useState<BranchRef[] | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as HTMLElement).closest(".branch-button")) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    GitService.Branches(project.root)
      .then((list) => setBranches(list ?? []))
      .catch(() => setBranches([]));
  }, [project.root]);

  const b = project.branch;
  const q = filter.trim().toLowerCase();
  const shown = (branches ?? []).filter((x) => !q || x.name.toLowerCase().includes(q));
  const local = shown.filter((x) => !x.remote);
  const remote = shown.filter((x) => x.remote);

  return (
    <div className="popup branch-popup" ref={ref}>
      <input className="popup-search" placeholder="Search branches" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
      <div className="popup-section">
        <div className="muted small">
          {b.upstream ? `Tracking ${b.upstream} · ${b.ahead} ahead · ${b.behind} behind` : "No upstream branch"}
        </div>
      </div>
      <div className="popup-list">
        {branches === null && <div className="muted small popup-item">Loading…</div>}
        {local.length > 0 && <div className="popup-label">Local</div>}
        {local.map((x) => (
          <div key={x.name} className={`popup-item ${x.current ? "current" : ""}`} title={x.upstream ? `→ ${x.upstream}` : undefined}>
            <BranchIcon />
            <span className="popup-item-name">{x.name}</span>
            {x.upstream && <span className="muted small">{x.upstream}</span>}
          </div>
        ))}
        {remote.length > 0 && <div className="popup-label">Remote</div>}
        {remote.map((x) => (
          <div key={x.name} className="popup-item">
            <BranchIcon />
            <span className="popup-item-name">{x.name}</span>
          </div>
        ))}
      </div>
      <div className="popup-footer muted small">Checkout, new branch, merge and rebase arrive with the branch milestone.</div>
    </div>
  );
}
