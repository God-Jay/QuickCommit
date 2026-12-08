import { useCallback, useEffect, useRef, useState } from "react";
import { GitService, WindowService, type ProjectSummary } from "../../bindings/quickcommit";
import { BranchStatus } from "../components/BranchStatus";
import { CommitWorkspace } from "../components/CommitWorkspace";
import { LogView } from "../components/LogView";
import { shortPath, STATE_LABEL } from "../format";
import { BranchIcon, CommitIcon, LogIcon, ProjectIcon } from "../icons";
import type { BranchRef } from "../../bindings/quickcommit/internal/git/models";
import { isMac, usePersistentState } from "../util";

type LeftTool = "commit" | "project" | null;

interface Props {
  project: ProjectSummary;
  active: boolean;
  dark: boolean;
}

/**
 * One project tab, laid out like an IDE: tool window buttons on the left
 * edge, the Commit tool window (changes + diff) in the middle, and the Git
 * tool window (Log) along the bottom.
 */
export function ProjectView({ project, active, dark }: Props) {
  const root = project.root;
  const [leftTool, setLeftTool] = usePersistentState<LeftTool>(`qc.leftTool:${root}`, "commit");
  const [gitOpen, setGitOpen] = usePersistentState(`qc.gitOpen:${root}`, true);
  const [gitHeight, setGitHeight] = usePersistentState("qc.gitHeight", 260);
  const [branchOpen, setBranchOpen] = useState(false);

  const toggleLeft = useCallback((tool: Exclude<LeftTool, null>) => setLeftTool(leftTool === tool ? null : tool), [leftTool, setLeftTool]);

  // ⌘0 Commit, ⌘9 Git, ⌘K commit window — only in the visible tab.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (!mod || e.shiftKey || e.altKey) return;
      if (e.key === "0") {
        e.preventDefault();
        toggleLeft("commit");
      } else if (e.key === "9") {
        e.preventDefault();
        setGitOpen(!gitOpen);
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        WindowService.OpenCommitDialog(root);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, root, gitOpen, setGitOpen, toggleLeft]);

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
          <button className="branch-button" onClick={() => setBranchOpen(!branchOpen)} title="Branches">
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
        <button onClick={() => WindowService.OpenCommitDialog(root)} title={`Open the commit window (${isMac ? "⌘K" : "Ctrl+K"})`}>
          Commit…
        </button>
      </header>

      <div className="project-body">
        <nav className="stripe" aria-label="Tool windows">
          <StripeButton label="Project" icon={<ProjectIcon />} active={leftTool === "project"} onClick={() => toggleLeft("project")} />
          <StripeButton label={`Commit (${isMac ? "⌘0" : "Alt+0"})`} icon={<CommitIcon />} active={leftTool === "commit"} onClick={() => toggleLeft("commit")} />
          <span className="spacer" />
          <StripeButton label={`Git (${isMac ? "⌘9" : "Alt+9"})`} icon={<LogIcon />} active={gitOpen} onClick={() => setGitOpen(!gitOpen)} />
        </nav>

        <div className="project-content">
          <div className="upper">
            {leftTool === "commit" && <CommitWorkspace root={root} mode="tool" active={active} dark={dark} />}
            {leftTool === "project" && (
              <div className="empty placeholder">
                <p>
                  <strong>Project</strong> — the file tree and read-only file viewer (with Annotate and file history) are planned after the Log and
                  branch work.
                </p>
              </div>
            )}
            {leftTool === null && <div className="empty placeholder">Open a tool window from the left edge.</div>}
          </div>
          {gitOpen && (
            <>
              <div className="splitter-h" onMouseDown={startResize} />
              <div className="git-tool" style={{ height: gitHeight }}>
                <LogView root={root} visible={active && gitOpen} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function StripeButton({ label, icon, active, onClick }: { label: string; icon: React.ReactNode; active: boolean; onClick: () => void }) {
  return (
    <button className={`stripe-btn ${active ? "active" : ""}`} title={label} aria-pressed={active} onClick={onClick}>
      {icon}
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
