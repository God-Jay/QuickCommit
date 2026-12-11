/**
 * Where feature areas plug into a project tab. Each area adds entries only
 * inside its own section below, so parallel work merges cleanly.
 *
 * - toolWindows: panels toggled from the left edge ("left": fills the main
 *   area, one at a time) or shown along the bottom ("bottom", one at a time).
 *   A left window can fill the main area while none is open (renderClosed)
 *   and say something on its button while it is closed (badge).
 * - projectBarItems: controls on the right of the project's top bar.
 * - projectBanners: full-width strips under the top bar (e.g. "Rebase in
 *   progress — Continue / Abort").
 */
import type { ReactNode } from "react";
import type { ProjectSummary } from "../bindings/quickcommit";
import { CommitWorkspace } from "./components/CommitWorkspace";
import { LogView } from "./components/LogView";
import { CommitIcon, LogIcon, ProjectIcon, TerminalIcon } from "./icons";
import { OperationBanner } from "./components/conflicts";
import { ConsoleIcon, ConsoleWindow, MoreMenu, StashIcon, StashWindow } from "./components/tools";
// History, annotate, project files (M3.1, M3.2, M4)
import { ProjectEditor, ProjectTool } from "./components/files/ProjectTool";
import { FilesBarItem } from "./components/files/FilesBarItem";
import { HistoryIcon } from "./components/files/icons";
import { HistoryTool } from "./components/history/HistoryTool";
import { RemoteBarItems } from "./components/remote"; // branches, remotes, fetch/pull/push (registers their actions)
import { TERMINAL_HOTKEY, TERMINAL_TOOL_ID, TerminalWindow } from "./components/terminal";

export interface ProjectContext {
  root: string;
  project: ProjectSummary;
  /** This project's tab is the visible one: only then react to shortcuts. */
  active: boolean;
  dark: boolean;
}

export interface ToolWindowDef {
  id: string;
  title: string;
  icon: ReactNode;
  side: "left" | "bottom";
  /** Toggles the tool window, e.g. "mod+0" (see hotkeys.ts). */
  hotkey?: string;
  render: (ctx: ProjectContext & { visible: boolean }) => ReactNode;
  /** Left windows: fills the main area while no left tool window is open (the first one that has it). */
  renderClosed?: (ctx: ProjectContext) => ReactNode;
  /** Shown on the window's button while it is closed, e.g. how many changes there are. */
  badge?: (ctx: ProjectContext) => ToolBadge | null;
}

export interface ToolBadge {
  text: string;
  /** Added to the button's tooltip. */
  title: string;
  tone?: "conflict";
}

export interface BarItemDef {
  id: string;
  render: (ctx: ProjectContext) => ReactNode;
}

export const toolWindows: ToolWindowDef[] = [
  // --- Core ---
  {
    id: "commit",
    title: "Commit",
    icon: <CommitIcon />,
    side: "left",
    hotkey: "mod+0",
    render: (c) => <CommitWorkspace root={c.root} mode="tool" active={c.active && c.visible} dark={c.dark} />,
    badge: ({ project: p }) => {
      const n = p.changes + p.untracked + p.conflicts;
      if (n === 0) return null;
      const parts = [
        p.changes > 0 && `${p.changes} changed`,
        p.untracked > 0 && `${p.untracked} unversioned`,
        p.conflicts > 0 && `${p.conflicts} ${p.conflicts === 1 ? "conflict" : "conflicts"}`,
      ].filter(Boolean);
      return { text: n > 99 ? "99+" : String(n), title: parts.join(", "), tone: p.conflicts > 0 ? "conflict" : undefined };
    },
  },
  {
    id: "git",
    title: "Git",
    icon: <LogIcon />,
    side: "bottom",
    hotkey: "mod+9",
    render: (c) => <LogView root={c.root} visible={c.active && c.visible} active={c.active} dark={c.dark} />,
  },

  // --- Local changes: partial commit, rollback, changelists, shelve (M1) ---

  // --- Log and history operations (M2.1, M2.2) ---

  // --- Branches, remotes, fetch/pull/push (M2.3–M2.5) ---

  // --- File history, annotate, project files (M3.1, M3.2, M4) ---
  {
    id: "project",
    title: "Project",
    icon: <ProjectIcon />,
    side: "left",
    hotkey: "mod+1",
    render: (c) => <ProjectTool root={c.root} rootName={c.project.name || c.root.slice(c.root.lastIndexOf("/") + 1)} active={c.active && c.visible} dark={c.dark} />,
    // The open files stay when the tree is hidden.
    renderClosed: (c) => <ProjectEditor root={c.root} rootName={c.project.name || c.root.slice(c.root.lastIndexOf("/") + 1)} active={c.active} dark={c.dark} />,
  },
  {
    id: "history",
    title: "History",
    icon: <HistoryIcon />,
    side: "bottom",
    render: (c) => <HistoryTool root={c.root} active={c.active && c.visible} dark={c.dark} />,
  },

  // --- Conflicts, stash, patches, command log, worktrees, settings (M3.3, M5) ---
  {
    id: "stash",
    title: "Stash",
    icon: <StashIcon />,
    side: "bottom",
    render: (c) => <StashWindow root={c.root} visible={c.active && c.visible} dark={c.dark} />,
  },
  {
    id: "console",
    title: "Console",
    icon: <ConsoleIcon />,
    side: "bottom",
    render: (c) => <ConsoleWindow root={c.root} />,
  },
  // --- Terminal ---
  {
    id: TERMINAL_TOOL_ID,
    title: "Terminal",
    icon: <TerminalIcon size={16} />,
    side: "bottom",
    hotkey: TERMINAL_HOTKEY,
    render: (c) => <TerminalWindow root={c.root} active={c.active && c.visible} dark={c.dark} />,
  },
];

export const projectBarItems: BarItemDef[] = [
  // --- Local changes (M1) ---

  // --- Log (M2.1, M2.2) ---

  // --- Branches, remotes, fetch/pull/push (M2.3–M2.5) ---
  { id: "remote", render: (c) => <RemoteBarItems root={c.root} active={c.active} /> },

  // --- History and files (M3.1, M3.2, M4) ---
  { id: "files", render: (c) => <FilesBarItem root={c.root} active={c.active} /> },

  // --- Conflicts and tools (M3.3, M5) ---
  { id: "tools-more", render: (c) => <MoreMenu root={c.root} active={c.active} /> },
];

export const projectBanners: BarItemDef[] = [
  // --- Conflicts and tools (M3.3, M5) ---
  { id: "operation", render: (c) => <OperationBanner root={c.root} project={c.project} /> },
];
