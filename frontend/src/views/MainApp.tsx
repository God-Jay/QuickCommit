import { useCallback, useEffect, useState } from "react";
import { Window } from "@wailsio/runtime";
import { ProjectService } from "../../bindings/quickcommit";
import { useOpenProjectEvent, useProjects } from "../api";
import { registerAction } from "../actions";
import { Close, Home as HomeIcon } from "../icons";
import { Home } from "./Home";
import { ProjectView } from "./ProjectView";

/** The main window: a Home tab with project cards, then one tab per open project. */
export function MainApp({ dark }: { dark: boolean }) {
  const { projects, reload } = useProjects();
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState(""); // "" is Home
  const [restored, setRestored] = useState(false);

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

  const openTab = useCallback((root: string) => {
    setTabs((t) => (t.includes(root) ? t : [...t, root]));
    setActive(root);
  }, []);

  const closeTab = (root: string) => {
    const i = tabs.indexOf(root);
    const next = tabs.filter((r) => r !== root);
    setTabs(next);
    if (active === root) setActive(next[Math.min(i, next.length - 1)] ?? "");
  };

  useOpenProjectEvent(openTab);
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
      <nav className="tab-bar" role="tablist">
        <button role="tab" aria-selected={active === ""} className={`tab home-tab ${active === "" ? "active" : ""}`} onClick={() => setActive("")} title="Projects">
          <HomeIcon />
          <span>Projects</span>
        </button>
        {tabs.map((root) => {
          const p = byRoot.get(root);
          if (!p) return null;
          const dirty = p.changes + p.untracked + p.conflicts > 0;
          return (
            <div
              key={root}
              role="tab"
              aria-selected={active === root}
              className={`tab ${active === root ? "active" : ""}`}
              onClick={() => setActive(root)}
              onAuxClick={(e) => e.button === 1 && closeTab(root)}
              title={root}
            >
              <span className="tab-name">{p.name}</span>
              {dirty && <span className="tab-dot" title="Has local changes" />}
              <button
                className="tab-close"
                title="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(root);
                }}
              >
                <Close size={10} />
              </button>
            </div>
          );
        })}
      </nav>

      <div className="tab-content">
        <div className="tab-panel" hidden={active !== ""}>
          <Home projects={projects} onOpen={openTab} onReload={reload} />
        </div>
        {/* Project tabs stay mounted so switching keeps their state. */}
        {tabs.map((root) => {
          const p = byRoot.get(root);
          if (!p) return null;
          return (
            <div key={root} className="tab-panel" hidden={active !== root}>
              <ProjectView project={p} active={active === root} dark={dark} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
