import { useEffect, useRef } from "react";
import { Events } from "@wailsio/runtime";
import { TrayDetails as TrayDetailsEvent } from "../../bindings/events";
import { FilesService, WindowService, type TrayDetailsRequest } from "../../bindings/quickcommit";
import { useProjects } from "../api";
import { BranchStatus } from "../components/BranchStatus";
import { STATE_LABEL } from "../format";
import { Folder } from "../icons";
import { isMac } from "../util";

/** The menu bar panel: every project's branch and changes at a glance. */
export function TrayPanel() {
  const { projects } = useProjects();
  const details = useDetailsOnHover();
  return (
    <div className="tray">
      <header className="tray-header">
        <strong>QuickCommit</strong>
        <span className="spacer" />
        <button onClick={() => WindowService.ShowProject("")}>Open</button>
      </header>
      <div className="tray-list" onScroll={details.hide}>
        {projects?.length === 0 && <div className="empty">No projects yet. Open QuickCommit to add one.</div>}
        {projects?.map((p) => {
          const counts = [
            p.changes > 0 && <span key="c" className="st-modified">{p.changes} changed</span>,
            p.untracked > 0 && <span key="u" className="st-untracked">{p.untracked} new</span>,
            p.conflicts > 0 && <span key="x" className="st-conflict">{p.conflicts} conflicts</span>,
          ].filter(Boolean);
          const open = () => WindowService.ShowProject(p.root);
          return (
            // A div, not a button: it holds the folder button.
            <div
              key={p.root}
              role="button"
              tabIndex={0}
              className="tray-item"
              onClick={open}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  open();
                }
              }}
              onMouseEnter={(e) => details.enter(p.root, e.currentTarget)}
              onMouseLeave={details.leave}
              // The details window shows the path on macOS.
              title={isMac ? undefined : p.root}
            >
              {/* Name and the folder button; below, the branch and how the working tree stands. */}
              <div className="tray-item-top">
                <span className="tray-name">{p.name}</span>
                {p.state && <span className="state-badge">{STATE_LABEL[p.state] ?? p.state}</span>}
                <span className="spacer" />
                <button
                  className="icon-btn tray-folder"
                  title="Open folder"
                  aria-label={`Open the ${p.name} folder`}
                  onClick={(e) => {
                    e.stopPropagation();
                    FilesService.OpenFolder(p.root).catch(() => {});
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <Folder size={14} />
                </button>
              </div>
              <div className="tray-item-bottom">
                {p.error ? (
                  <span className="error-text">{p.error}</span>
                ) : (
                  <>
                    <BranchStatus branch={p.branch} compact />
                    <span className="spacer" />
                    {counts.length > 0 ? counts : <span className="muted">Clean</span>}
                  </>
                )}
              </div>
            </div>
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

/** How long the pointer rests on a project before its details show. */
const SHOW_DELAY = 250;

/**
 * Shows the details window beside the project under the pointer (macOS
 * only). Once it is showing, moving to another project switches at once.
 * The backend hides it when the pointer has left both the row and the
 * details, and says so with an empty TrayDetails event.
 */
function useDetailsOnHover() {
  const timer = useRef(0);
  const showing = useRef(false);

  useEffect(() => {
    const offHidden = Events.On(TrayDetailsEvent, (ev) => {
      if (!(ev.data as TrayDetailsRequest).root) showing.current = false;
    });
    // The backend hides the details window with the panel.
    const reset = () => {
      window.clearTimeout(timer.current);
      showing.current = false;
    };
    window.addEventListener("blur", reset);
    return () => {
      offHidden();
      window.removeEventListener("blur", reset);
      window.clearTimeout(timer.current);
    };
  }, []);

  const enter = (root: string, row: HTMLElement) => {
    if (!isMac) return;
    window.clearTimeout(timer.current);
    const ask = () => {
      showing.current = true;
      WindowService.TrayDetails(root, Math.round(row.getBoundingClientRect().top));
    };
    if (showing.current) ask();
    else timer.current = window.setTimeout(ask, SHOW_DELAY);
  };
  const leave = () => {
    if (!isMac) return;
    window.clearTimeout(timer.current);
    WindowService.LeaveTrayDetails();
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    if (!showing.current) return;
    showing.current = false;
    WindowService.HideTrayDetails();
  };
  return { enter, leave, hide };
}
