import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Window } from "@wailsio/runtime";
import { ProjectService } from "../../bindings/quickcommit";
import { useOpenFailure, useOpenProjectEvent, useProjects } from "../api";
import type { ProjectSummary } from "../../bindings/quickcommit";
import { registerAction } from "../actions";
import { offerInit } from "../components/initRepo";
import { useHotkey } from "../hotkeys";
import { Close, Home as HomeIcon, Plus } from "../icons";
import { showContextMenu, type MenuItem } from "../ui/ContextMenu";
import { notifyError } from "../ui/toast";
import { isMac } from "../util";
import { Home } from "./Home";
import { ProjectView } from "./ProjectView";

/**
 * The main window: the Projects page and the open projects. The top bar (in
 * the title bar, next to the traffic lights) holds the project tabs, then the
 * active project's branch and actions, as in GoLand's main toolbar.
 */
export function MainApp({ dark }: { dark: boolean }) {
  const { projects, reload, reorder, setInMenuBar } = useProjects();
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState(""); // "" is Home
  const [restored, setRestored] = useState(false);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);

  // Restore the tabs from the last run.
  useEffect(() => {
    ProjectService.Tabs()
      .then((t) => {
        setTabs(t.open ?? []);
        setActive(t.active ?? "");
      })
      .finally(() => setRestored(true));
  }, []);

  // Drop tabs whose project was removed.
  useEffect(() => {
    if (!projects) return;
    const known = new Set(projects.map((p) => p.root));
    setTabs((t) => (t.every((r) => known.has(r)) ? t : t.filter((r) => known.has(r))));
    setActive((a) => (a && !known.has(a) ? "" : a));
  }, [projects]);

  // Remember them for the next run.
  useEffect(() => {
    if (restored) ProjectService.SetTabs({ open: tabs, active }).catch(() => {});
  }, [tabs, active, restored]);

  /** Opens a project's tab, or switches to Home for "". */
  const openTab = useCallback((root: string) => {
    if (root) setTabs((t) => (t.includes(root) ? t : [...t, root]));
    setActive(root);
  }, []);

  const closeTab = (root: string) => {
    const i = tabs.indexOf(root);
    const next = tabs.filter((r) => r !== root);
    setTabs(next);
    if (active === root) setActive(next[Math.min(i, next.length - 1)] ?? "");
  };

  useOpenProjectEvent(openTab);
  useOpenFailure(async (f) => {
    if (!f.notRepo) return notifyError("Could not open the folder", f.error);
    const root = await offerInit(f.path);
    if (root) openTab(root);
  });
  useEffect(() => {
    registerAction("project.open", openTab);
  }, [openTab]);

  const byRoot = new Map((projects ?? []).map((p) => [p.root, p]));
  const activeProject = byRoot.get(active);

  useEffect(() => {
    Window.SetTitle(activeProject ? `${activeProject.name} — QuickCommit` : "QuickCommit").catch(() => {});
  }, [activeProject?.name]);

  return (
    <div className="main-app">
      <header className={`title-bar ${isMac ? "mac" : ""}`}>
        <ProjectTabs projects={projects ?? []} open={tabs} active={active} onSwitch={setActive} onOpen={openTab} onClose={closeTab} />
        <div className="title-bar-slot" ref={setBarSlot} />
      </header>

      <div className="tab-content">
        <div className="tab-panel" hidden={active !== ""}>
          <Home projects={projects} onOpen={openTab} onReload={reload} onReorder={reorder} onShowInMenuBar={setInMenuBar} />
        </div>
        {/* Project tabs stay mounted so switching keeps their state. */}
        {tabs.map((root) => {
          const p = byRoot.get(root);
          if (!p) return null;
          return (
            <div key={root} className="tab-panel" hidden={active !== root}>
              <ProjectView project={p} active={active === root} dark={dark} barSlot={barSlot} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The first letter of a project in a coloured square, as in GoLand's project widget. */
function ProjectBadge({ name }: { name: string }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (
    <span className="project-badge" style={{ background: `hsl(${Math.abs(h) % 360} 55% 52%)` }} aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * The open projects as tabs in the top bar, one click (or Ctrl+Tab) apart,
 * with Projects (Home) first and "+" to open another project.
 */
function ProjectTabs({
  projects,
  open,
  active,
  onSwitch,
  onOpen,
  onClose,
}: {
  projects: ProjectSummary[];
  open: string[];
  active: string;
  onSwitch: (root: string) => void;
  onOpen: (root: string) => void;
  onClose: (root: string) => void;
}) {
  const byRoot = new Map(projects.map((p) => [p.root, p]));
  const shown = open.filter((r) => byRoot.has(r));
  const others = projects.filter((p) => !open.includes(p.root));
  // Ctrl+Tab / Ctrl+Shift+Tab: next / previous project (Projects counts as one).
  const cycle = (step: number) => {
    const all = ["", ...shown];
    onSwitch(all[(all.indexOf(active) + step + all.length) % all.length]);
  };
  useHotkey("ctrl+tab", () => cycle(1));
  useHotkey("ctrl+shift+tab", () => cycle(-1));
  // Past what fits, the tabs scroll: keep the current one in sight.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const show = () => nav.current?.querySelector(".title-tab.active")?.scrollIntoView({ inline: "nearest", block: "nearest" });
    show();
    const resized = new ResizeObserver(show);
    if (nav.current) resized.observe(nav.current);
    return () => resized.disconnect();
  }, [active, shown.length]);
  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, [
      ...others.map((p): MenuItem => ({ label: p.name, onClick: () => onOpen(p.root) })),
      others.length > 0 && { separator: true },
      { label: "All Projects…", onClick: () => onSwitch("") },
    ]);
  };
  return (
    <nav ref={nav} className="title-tabs" role="tablist" aria-label="Projects" style={{ "--tabs": shown.length } as CSSProperties}>
      <button role="tab" aria-selected={active === ""} className={`title-tab home ${active === "" ? "active" : ""}`} onClick={() => onSwitch("")} title="All Projects">
        <HomeIcon />
      </button>
      {shown.map((root) => {
        const p = byRoot.get(root)!;
        const dirty = p.changes + p.untracked + p.conflicts > 0;
        return (
          <div
            key={root}
            role="tab"
            aria-selected={active === root}
            className={`title-tab ${active === root ? "active" : ""}`}
            onMouseDown={(e) => e.button === 0 && onSwitch(root)}
            onAuxClick={(e) => e.button === 1 && onClose(root)}
            title={root}
          >
            <ProjectBadge name={p.name} />
            <span className="title-tab-name">{p.name}</span>
            {dirty && <span className="title-tab-dot" title="Has local changes" />}
            <button
              className="title-tab-close"
              title="Close project"
              aria-label={`Close ${p.name}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => onClose(root)}
            >
              <Close size={9} />
            </button>
          </div>
        );
      })}
      <button className="title-tab add" title="Open project" onClick={more}>
        <Plus size={12} />
      </button>
    </nav>
  );
}
