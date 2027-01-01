import { useState } from "react";
import { ProjectService, WindowService, type ProjectSummary } from "../../bindings/quickcommit";
import { BranchStatus } from "../components/BranchStatus";
import { offerInit } from "../components/initRepo";
import { CloneButton } from "../components/remote";
import { useDragReorder } from "../components/useDragReorder";
import { relativeTime, shortPath, STATE_LABEL } from "../format";
import { Close, Moon, Plus, Refresh, Sun } from "../icons";
import { errorMessage, isMac, usePrefersDark } from "../util";
import { runAction } from "../actions";
import { switchTheme } from "../theme";
import { GearIcon } from "../components/tools/icons";

interface Props {
  projects: ProjectSummary[] | null;
  onOpen: (root: string) => void;
  onReload: () => void;
  onReorder: (roots: string[]) => Promise<void>;
  onShowInMenuBar: (root: string, show: boolean) => Promise<void>;
}

/** The home tab: one card per project, live. Dragging a card reorders them, here and in the menu bar panel. */
export function Home({ projects, onOpen, onReload, onReorder, onShowInMenuBar }: Props) {
  const [error, setError] = useState<string | null>(null);
  const dark = usePrefersDark();
  const toggleTheme = () => {
    setError(null);
    switchTheme(dark ? "light" : "dark").catch((err) => setError(errorMessage(err)));
  };
  const { grid, onPointerDown } = useDragReorder(
    (projects ?? []).map((p) => p.root),
    (order) => {
      setError(null);
      onReorder(order).catch((err) => setError(errorMessage(err)));
    },
  );

  const toggleMenuBar = (p: ProjectSummary) => {
    setError(null);
    onShowInMenuBar(p.root, !p.inMenuBar).catch((err) => setError(errorMessage(err)));
  };

  const add = async () => {
    setError(null);
    try {
      const chosen = await ProjectService.Choose();
      const root = chosen.notRepo ? await offerInit(chosen.notRepo) : chosen.root;
      if (root) onOpen(root);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="home">
      <header className="home-header">
        <h1>Projects</h1>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={onReload}>
          <Refresh />
        </button>
        {isMac && (
          <button className="icon-btn" title={dark ? "Switch to Light Mode" : "Switch to Dark Mode"} aria-label={dark ? "Switch to Light Mode" : "Switch to Dark Mode"} onClick={toggleTheme}>
            {dark ? <Sun /> : <Moon />}
          </button>
        )}
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={() => runAction("settings.open")}>
          <GearIcon />
        </button>
        <CloneButton />
        <button className="primary with-icon" onClick={add}>
          <Plus /> Add Project
        </button>
      </header>
      {error && <p className="error-text home-error">{error}</p>}

      {projects && projects.length === 0 ? (
        <div className="home-empty">
          <p>No projects yet. Add a Git repository to see its branch and changes here.</p>
          <button className="primary with-icon" onClick={add}>
            <Plus /> Add Project
          </button>
        </div>
      ) : (
        <div className="cards" ref={grid} onPointerDown={onPointerDown}>
          {projects?.map((p) => (
            <ProjectCard key={p.root} project={p} onOpen={() => onOpen(p.root)} onToggleMenuBar={() => toggleMenuBar(p)} />
          ))}
        </div>
      )}
    </div>
  );
}

function ProjectCard({ project: p, onOpen, onToggleMenuBar }: { project: ProjectSummary; onOpen: () => void; onToggleMenuBar: () => void }) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const dirty = p.changes + p.untracked + p.conflicts > 0;

  return (
    <article className={`card ${p.error ? "broken" : ""}`} data-root={p.root} onClick={onOpen} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen()}>
      <header className="card-header">
        <div className="card-title">
          <h2>{p.name}</h2>
          <span className="card-path" title={p.root}>
            {shortPath(p.root)}
          </span>
        </div>
        {confirmRemove ? (
          <span className="card-confirm" onClick={(e) => e.stopPropagation()}>
            Remove from list?
            <button onClick={() => ProjectService.Remove(p.root)}>Remove</button>
            <button onClick={() => setConfirmRemove(false)}>Keep</button>
          </span>
        ) : (
          <button
            className="icon-btn card-remove"
            title="Remove from list (the folder is not touched)"
            onClick={(e) => {
              e.stopPropagation();
              setConfirmRemove(true);
            }}
          >
            <Close />
          </button>
        )}
      </header>

      {p.error ? (
        <p className="error-text card-error">{p.error}</p>
      ) : (
        <>
          <div className="card-row">
            <BranchStatus branch={p.branch} />
            {p.state && <span className="state-badge">{STATE_LABEL[p.state] ?? p.state}</span>}
          </div>
          <div className="card-row counts">
            {dirty ? (
              <>
                {p.changes > 0 && <span className="st-modified">{p.changes} changed</span>}
                {p.untracked > 0 && <span className="st-untracked">{p.untracked} unversioned</span>}
                {p.conflicts > 0 && <span className="st-conflict">{p.conflicts} conflicts</span>}
              </>
            ) : (
              <span className="muted">Working tree clean</span>
            )}
          </div>
          <div className="card-commit">
            {p.lastCommit ? (
              <>
                <span className="commit-subject">{p.lastCommit.subject}</span>
                <span className="muted">
                  {p.lastCommit.author} · {relativeTime(p.lastCommit.time)}
                </span>
              </>
            ) : (
              <span className="muted">No commits yet</span>
            )}
          </div>
        </>
      )}
      <footer className="card-actions" onClick={(e) => e.stopPropagation()}>
        {!p.error && (
          <>
            <button onClick={onOpen}>Open</button>
            <button disabled={!dirty} onClick={() => WindowService.OpenCommitDialog(p.root)} title="Open the commit window (⌘K)">
              Commit…
            </button>
          </>
        )}
        <span className="spacer" />
        {/* Down here, well away from the remove button. */}
        <button
          className="card-switch"
          role="switch"
          aria-checked={p.inMenuBar}
          aria-label={`Show ${p.name} in the menu bar`}
          title="Show this project in the menu bar"
          onClick={onToggleMenuBar}
        >
          Menu bar
          <span className="switch-track" />
        </button>
      </footer>
    </article>
  );
}
