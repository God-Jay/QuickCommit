import { WindowService } from "../../bindings/quickcommit";
import { useProjects } from "../api";
import { BranchStatus } from "../components/BranchStatus";
import { STATE_LABEL } from "../format";

/** The menu bar panel: every project's branch and changes at a glance. */
export function TrayPanel() {
  const { projects } = useProjects();

  return (
    <div className="tray">
      <header className="tray-header">
        <strong>QuickCommit</strong>
        <span className="spacer" />
        <button onClick={() => WindowService.ShowProject("")}>Open</button>
      </header>
      <div className="tray-list">
        {projects?.length === 0 && <div className="empty">No projects yet. Open QuickCommit to add one.</div>}
        {projects?.map((p) => {
          const counts = [
            p.changes > 0 && <span key="c" className="st-modified">{p.changes} changed</span>,
            p.untracked > 0 && <span key="u" className="st-untracked">{p.untracked} new</span>,
            p.conflicts > 0 && <span key="x" className="st-conflict">{p.conflicts} conflicts</span>,
          ].filter(Boolean);
          return (
            <button key={p.root} className="tray-item" onClick={() => WindowService.ShowProject(p.root)} title={p.root}>
              <div className="tray-item-top">
                <span className="tray-name">{p.name}</span>
                {p.state && <span className="state-badge">{STATE_LABEL[p.state] ?? p.state}</span>}
                <span className="spacer" />
                {!p.error && <BranchStatus branch={p.branch} compact />}
              </div>
              <div className="tray-item-bottom">
                {p.error ? <span className="error-text">{p.error}</span> : counts.length > 0 ? counts : <span className="muted">Clean</span>}
              </div>
            </button>
          );
        })}
      </div>
      <footer className="tray-footer">
        <span className="spacer" />
        <button className="link" onClick={() => WindowService.Quit()}>
          Quit
        </button>
      </footer>
    </div>
  );
}
