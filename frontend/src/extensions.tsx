/**
 * Where feature areas plug into a project tab. Each area adds entries only
 * inside its own section below, so parallel work merges cleanly.
 *
 * - toolWindows: panels toggled from the left edge ("left": fills the main
 *   area, one at a time) or shown along the bottom ("bottom", one at a time).
 * - projectBarItems: controls on the right of the project's top bar.
 * - projectBanners: full-width strips under the top bar (e.g. "Rebase in
 *   progress — Continue / Abort").
 */
import type { ReactNode } from "react";
import type { ProjectSummary } from "../bindings/quickcommit";
import { CommitWorkspace } from "./components/CommitWorkspace";
import { LogView } from "./components/LogView";
import { CommitIcon, LogIcon, ProjectIcon } from "./icons";
// History, annotate, project files (M3.1, M3.2, M4)
import { ProjectTool } from "./components/files/ProjectTool";
import { FilesBarItem } from "./components/files/FilesBarItem";
import { HistoryIcon } from "./components/files/icons";
import { HistoryTool } from "./components/history/HistoryTool";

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
  },
  {
    id: "git",
    title: "Git",
    icon: <LogIcon />,
    side: "bottom",
    hotkey: "mod+9",
    render: (c) => <LogView root={c.root} visible={c.active && c.visible} />,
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
  },
  {
    id: "history",
    title: "History",
    icon: <HistoryIcon />,
    side: "bottom",
    render: (c) => <HistoryTool root={c.root} active={c.active && c.visible} dark={c.dark} />,
  },

  // --- Conflicts, stash, patches, command log, worktrees, settings (M3.3, M5) ---
];

export const projectBarItems: BarItemDef[] = [
  // --- Local changes (M1) ---

  // --- Log (M2.1, M2.2) ---

  // --- Branches, remotes, fetch/pull/push (M2.3–M2.5) ---

  // --- History and files (M3.1, M3.2, M4) ---
  { id: "files", render: (c) => <FilesBarItem root={c.root} active={c.active} /> },

  // --- Conflicts and tools (M3.3, M5) ---
];

export const projectBanners: BarItemDef[] = [
  // --- Conflicts and tools (M3.3, M5) ---
];
