import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { FilesService, WindowService, type ProjectSummary } from "../../bindings/quickcommit";
import { BranchStatus } from "../components/BranchStatus";
import { registerAction, runAction } from "../actions";
import { projectBanners, projectBarItems, toolWindows, type ProjectContext, type ToolWindowDef } from "../extensions";
import { hotkeyLabel, useHotkey } from "../hotkeys";
import { ChevronDown, Folder, TerminalIcon } from "../icons";
import { TERMINAL_HOTKEY } from "../components/terminal";
import { OpsStrip } from "../ui/OpsStrip";
import { notifyError } from "../ui/toast";
import { STATE_LABEL } from "../format";
import { usePersistentState } from "../util";

interface Props {
  project: ProjectSummary;
  active: boolean;
  dark: boolean;
  /** Where the active project draws its branch and actions: the window's top bar. */
  barSlot: HTMLElement | null;
}

/**
 * One project tab, laid out like an IDE: tool window buttons on the left
 * edge, the active left tool window in the middle (Commit: changes + diff),
 * and the active bottom tool window (Git: Log) along the bottom. The tool
 * windows themselves come from extensions.tsx.
 */
export function ProjectView({ project, active, dark, barSlot }: Props) {
  const root = project.root;
  const [leftTool, setLeftTool] = usePersistentState<string | null>(`qc.leftTool:${root}`, "commit");
  const [bottomTool, setBottomTool] = usePersistentState<string | null>(`qc.bottomTool:${root}`, "git");
  const [gitHeight, setGitHeight] = usePersistentState("qc.gitHeight", 260);
  const ctx: ProjectContext = { root, project, active, dark };

  const left = toolWindows.filter((t) => t.side === "left");
  const bottom = toolWindows.filter((t) => t.side === "bottom");
  const leftDef = left.find((t) => t.id === leftTool);
  const bottomDef = bottom.find((t) => t.id === bottomTool);
  const closedDef = left.find((t) => t.renderClosed);

  const toggle = useCallback(
    (id: string, show?: boolean) => {
      const def = toolWindows.find((t) => t.id === id);
      if (!def) return;
      const current = def.side === "left" ? leftTool : bottomTool;
      if (show === false && current !== id) return; // hiding a window that isn't shown
      const next = (show ?? current !== id) ? id : null;
      if (def.side === "left") setLeftTool(next);
      else setBottomTool(next);
    },
    [leftTool, bottomTool, setLeftTool, setBottomTool],
  );

  // toolwindow.show(root, id) from other features, e.g. "show this commit in the Log".
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const leftToolRef = useRef(leftTool);
  leftToolRef.current = leftTool;
  useEffect(() => {
    const prev = toolWindowOpeners.get(root);
    toolWindowOpeners.set(root, (id, show) => {
      if (id !== EDITOR) toggleRef.current(id, show);
      // With no left window open the open files already fill the main area.
      else if (leftToolRef.current !== null) toggleRef.current("project", true);
    });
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

  // The branch and the project's actions sit in the window's top bar (MainApp), like GoLand's.
  const bar = (
    <div className="project-bar">
      <div className="branch-widget">
        <button className="branch-button" onClick={() => runAction("branches.popup", root)} title="Branches">
          <BranchStatus branch={project.branch} />
          <ChevronDown size={11} />
        </button>
      </div>
      {project.state && <span className="state-badge">{STATE_LABEL[project.state] ?? project.state} in progress</span>}
      <span className="spacer" />
      <button
        className="icon-btn"
        title={`Open folder\n${root}`}
        aria-label="Open folder"
        onClick={() => FilesService.OpenFolder(root).catch((err) => notifyError("Could not open the folder", err))}
      >
        <Folder />
      </button>
      <button className="icon-btn" title={`Terminal (${hotkeyLabel(TERMINAL_HOTKEY)})\nA shell in ${root}`} aria-label="Terminal" onClick={() => runAction("terminal.show", root)}>
        <TerminalIcon />
      </button>
      {projectBarItems.map((item) => (
        <span key={item.id} className="bar-item">
          {item.render(ctx)}
        </span>
      ))}
      <button onClick={() => WindowService.OpenCommitDialog(root)} title={`Open the commit window (${hotkeyLabel("mod+k")})`}>
        Commit…
      </button>
    </div>
  );
  return (
    <div className="project-view">
      {barSlot && active && createPortal(bar, barSlot)}
      {projectBanners.map((b) => (
        <div key={b.id}>{b.render(ctx)}</div>
      ))}
      <OpsStrip root={root} />

      <div className="project-body">
        <nav className="stripe" aria-label="Tool windows">
          {left.map((t) => (
            <ToolButton key={t.id} def={t} ctx={ctx} activeId={leftTool} onToggle={toggle} />
          ))}
          <span className="spacer" />
          {bottom.map((t) => (
            <ToolButton key={t.id} def={t} ctx={ctx} activeId={bottomTool} onToggle={toggle} />
          ))}
        </nav>

        <div className="project-content">
          <div className="upper">
            {leftDef ? (
              leftDef.render({ ...ctx, visible: true })
            ) : closedDef?.renderClosed ? (
              closedDef.renderClosed(ctx)
            ) : (
              <div className="empty placeholder">Open a tool window from the left edge.</div>
            )}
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

/** Per-project tool window toggles, for the toolwindow.show / toolwindow.hide actions. */
const toolWindowOpeners = new Map<string, (id: string, show: boolean) => void>();
registerAction("toolwindow.show", (root: string, id: string) => toolWindowOpeners.get(root)?.(id, true));
registerAction("toolwindow.hide", (root: string, id: string) => toolWindowOpeners.get(root)?.(id, false));
/** Not a tool window: the open files, which fill the main area while no left window is open. */
const EDITOR = "editor";
registerAction("editor.show", (root: string) => toolWindowOpeners.get(root)?.(EDITOR, true));

function ToolButton({ def, ctx, activeId, onToggle }: { def: ToolWindowDef; ctx: ProjectContext; activeId: string | null; onToggle: (id: string) => void }) {
  useHotkey(def.hotkey, () => onToggle(def.id), ctx.active);
  const open = activeId === def.id;
  const badge = open ? null : (def.badge?.(ctx) ?? null);
  const label = (def.hotkey ? `${def.title} (${hotkeyLabel(def.hotkey)})` : def.title) + (badge ? `\n${badge.title}` : "");
  return (
    <button className={`stripe-btn ${open ? "active" : ""}`} title={label} aria-pressed={open} onClick={() => onToggle(def.id)}>
      {def.icon}
      {badge && <span className={`stripe-badge ${badge.tone ?? ""}`}>{badge.text}</span>}
    </button>
  );
}
