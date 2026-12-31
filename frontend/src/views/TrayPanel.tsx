import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Events } from "@wailsio/runtime";
import { TrayDetails as TrayDetailsEvent } from "../../bindings/events";
import { FilesService, WindowService, type TrayDetailsRequest } from "../../bindings/quickcommit";
import { useProjects } from "../api";
import { BranchStatus } from "../components/BranchStatus";
import { STATE_LABEL } from "../format";
import { Filter, Folder } from "../icons";
import { formatSince } from "../components/changes/timeFilter";
import { isMac } from "../util";

/** The menu bar panel: the branch and changes of every project shown here, at a glance. */
export function TrayPanel() {
  const { projects: all } = useProjects();
  // The Menu bar switch on a project's card leaves it out of here.
  const projects = useMemo(() => all?.filter((p) => p.inMenuBar), [all]);
  const details = useDetailsOnHover();
  const header = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLElement>(null);
  useFitHeight(projects, header, list, footer);
  return (
    <div className="tray">
      {/* The whole row opens the main window on Home. */}
      <button ref={header as React.RefObject<HTMLButtonElement>} className="tray-header tray-open" onClick={() => WindowService.ShowProject("")}>
        <strong>Open QuickCommit</strong>
      </button>
      <div ref={list} className="tray-list" onScroll={details.hide}>
        {projects?.length === 0 && <div className="empty">{all?.length ? "Every project is hidden here. Open QuickCommit to show some." : "No projects yet. Open QuickCommit to add one."}</div>}
        {projects?.map((p) => {
          // With a time filter (set in the details), only the files changed since then.
          const since = p.since ?? 0;
          const n = (since > 0 && p.sinceCounts) || p;
          const counts = [
            n.changes > 0 && <span key="c" className="st-modified">{n.changes} changed</span>,
            n.untracked > 0 && <span key="u" className="st-untracked">{n.untracked} new</span>,
            n.conflicts > 0 && <span key="x" className="st-conflict">{n.conflicts} conflicts</span>,
          ].filter(Boolean);
          const anyChanges = p.changes + p.untracked + p.conflicts > 0;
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
                    {since > 0 && anyChanges && (
                      <span className="tray-since muted" title={`Only files changed since ${formatSince(since)}`}>
                        <Filter size={11} />
                      </span>
                    )}
                    {counts.length > 0 ? counts : <span className="muted">{anyChanges ? `None since ${formatSince(since)}` : "Clean"}</span>}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <footer ref={footer} className="tray-footer">
        <span className="spacer" />
        <button className="link" onClick={() => WindowService.Quit()}>
          Quit
        </button>
      </footer>
    </div>
  );
}

/** Projects shown before the list scrolls. */
const MAX_ROWS = 8;

/**
 * Fits the panel's height to its projects, up to MAX_ROWS of them; past
 * that the list scrolls, with half of the next row showing so it's clear
 * there is more. The backend keeps the height within bounds.
 */
function useFitHeight(
  projects: unknown,
  header: React.RefObject<HTMLElement | null>,
  list: React.RefObject<HTMLDivElement | null>,
  footer: React.RefObject<HTMLElement | null>,
) {
  const last = useRef(0);
  useLayoutEffect(() => {
    const el = list.current;
    if (!projects || !el || !header.current || !footer.current) return;
    const rows = Array.from(el.children) as HTMLElement[];
    const shown = rows.slice(0, MAX_ROWS).reduce((h, row) => h + row.offsetHeight, 0);
    const peek = rows.length > MAX_ROWS ? rows[MAX_ROWS].offsetHeight / 2 : 0;
    const style = getComputedStyle(el);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const height = Math.ceil(header.current.offsetHeight + padding + shown + peek + footer.current.offsetHeight);
    if (height === last.current) return;
    last.current = height;
    WindowService.SetTrayHeight(height).catch(() => {});
  }, [projects, header, list, footer]);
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
