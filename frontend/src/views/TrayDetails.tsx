import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { RepoChanged, TrayDetails as TrayDetailsEvent } from "../../bindings/events";
import { ProjectService, RemoteService, WindowService, type ProjectDetails, type TrayDetailsRequest } from "../../bindings/quickcommit";
import type { CommitInfo } from "../../bindings/quickcommit/internal/git/models";
import { BranchStatus } from "../components/BranchStatus";
import { FileIcon } from "../components/FileTypeIcon";
import { SINCE_PRESETS, formatSince } from "../components/changes/timeFilter";
import { STATE_LABEL, baseName, relativeTime, shortPath } from "../format";
import { Filter } from "../icons";
import { errorMessage } from "../util";

const STATUS_LETTER: Record<string, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflict: "C" };

/** Changed files listed before "Show all". */
const COLLAPSED_FILES = 8;

type FetchState = { running: true } | { running: false; error?: string };

/**
 * The details window beside the menu bar panel: more about the project the
 * pointer rests on. This page draws the card and reports its height; the
 * backend fits the transparent window around it, level with the project's
 * row, and shows it.
 */
export function TrayDetails() {
  const [shown, setShown] = useState<{ root: string; side: string; details: ProjectDetails } | null>(null);
  const [expanded, setExpanded] = useState(""); // the project whose changed files are all listed
  const [picking, setPicking] = useState(""); // the project whose time filter choices are open
  const [fetches, setFetches] = useState<Record<string, FetchState>>({});
  const cache = useRef(new Map<string, ProjectDetails>());
  const want = useRef<TrayDetailsRequest>({ root: "", side: "left" }); // root "" once the details hide
  const card = useRef<HTMLDivElement>(null);
  const reported = useRef<{ shown: unknown; height: number }>({ shown: null, height: 0 });

  useEffect(() => {
    const load = async (root: string) => {
      const details = await ProjectService.Details(root);
      cache.current.set(root, details);
      // Only draw it if that project is still the one asked for.
      if (want.current.root === root) setShown({ root, side: want.current.side, details });
    };
    const offRequest = Events.On(TrayDetailsEvent, (ev) => {
      const req = ev.data as TrayDetailsRequest;
      want.current = req;
      if (!req.root) {
        setExpanded("");
        setPicking("");
        return;
      }
      // Show what we have at once and refresh it behind.
      const cached = cache.current.get(req.root);
      if (cached) setShown({ root: req.root, side: req.side, details: cached });
      load(req.root);
    });
    const offRepo = Events.On(RepoChanged, (ev) => {
      const root = ev.data?.root;
      if (!root) return;
      cache.current.delete(root);
      if (want.current.root === root) load(root);
    });
    return () => {
      offRequest();
      offRepo();
    };
  }, []);

  // Report the card's height whenever a project is drawn and whenever the
  // height changes (files expanded, a fetch error shown), so the backend can
  // fit the window to it and show it. Don't wait for an animation frame
  // here: WebKit doesn't run requestAnimationFrame in a hidden window.
  useLayoutEffect(() => {
    const el = card.current;
    if (!shown || !el) return;
    const height = Math.ceil(el.getBoundingClientRect().height);
    if (reported.current.shown === shown && reported.current.height === height) return;
    reported.current = { shown, height };
    WindowService.ShowTrayDetails(shown.root, height);
  });

  const fetchNow = async (root: string) => {
    if (fetches[root]?.running) return;
    setFetches((f) => ({ ...f, [root]: { running: true } }));
    try {
      await RemoteService.Fetch(root, "");
      setFetches((f) => ({ ...f, [root]: { running: false } }));
    } catch (err) {
      setFetches((f) => ({ ...f, [root]: { running: false, error: errorMessage(err) } }));
    }
  };

  if (!shown) return null;
  return (
    // Keyed by project, so each one starts scrolled to the top.
    <div ref={card} key={shown.root} className={`tray-details-card side-${shown.side}`}>
      <DetailsBody
        details={shown.details}
        expanded={expanded === shown.root}
        onExpand={(on) => setExpanded(on ? shown.root : "")}
        fetch={fetches[shown.root]}
        onFetch={() => fetchNow(shown.root)}
        picking={picking === shown.root}
        onPick={(on) => setPicking(on ? shown.root : "")}
        onSince={(since) => {
          setPicking("");
          // The backend says the project changed; the panel and these details reload.
          ProjectService.SetSince(shown.root, since ?? 0).catch(() => {});
        }}
      />
    </div>
  );
}

function DetailsBody({
  details: d,
  expanded,
  onExpand,
  fetch,
  onFetch,
  picking,
  onPick,
  onSince,
}: {
  details: ProjectDetails;
  expanded: boolean;
  onExpand: (on: boolean) => void;
  fetch: FetchState | undefined;
  onFetch: () => void;
  /** The time filter's choices are open. */
  picking: boolean;
  onPick: (on: boolean) => void;
  onSince: (since: number | null) => void;
}) {
  const p = d.summary;
  const files = d.files ?? [];
  const incoming = d.incoming ?? [];
  const recent = d.recent ?? [];
  const unpushed = new Set(d.unpushed ?? []);
  const listed = expanded ? files : files.slice(0, COLLAPSED_FILES);
  const hidden = files.length - listed.length + d.moreFiles;
  const fetching = fetch?.running === true;
  const since = p.since ?? 0;
  const counts = (since > 0 && p.sinceCounts) || p;
  const anyChanges = p.changes + p.untracked + p.conflicts > 0;
  return (
    <>
      <header className="td-head">
        <div className="td-title">
          <strong>{p.name}</strong>
          {p.state && <span className="state-badge">{STATE_LABEL[p.state] ?? p.state}</span>}
        </div>
        <div className="td-path muted">{shortPath(p.root)}</div>
        {!p.error && (
          <div className="td-actions">
            <button className="primary" disabled={!anyChanges} onClick={() => WindowService.OpenCommitDialog(p.root)}>
              Commit…
            </button>
            <button disabled={fetching || d.remotes === 0} onClick={onFetch}>
              {fetching ? "Fetching…" : "Fetch"}
            </button>
            <span className="td-ellipsis small muted">
              {d.remotes === 0 ? "No remotes" : fetching ? "" : d.lastFetch ? `Fetched ${relativeTime(d.lastFetch)}` : "Never fetched"}
            </span>
          </div>
        )}
        {fetch && !fetch.running && fetch.error && <div className="td-fetch-error error-text small">{fetch.error}</div>}
      </header>

      <div className="td-scroll">
      {p.error ? (
        <section className="td-section">
          <div className="error-text">{p.error}</div>
        </section>
      ) : (
        <>
          <section className="td-section">
            <h4>Branch</h4>
            <div className="td-row">
              <BranchStatus branch={p.branch} />
            </div>
            {p.branch.upstream && (
              <div className="td-row small muted">
                <span className="td-ellipsis">Tracks {p.branch.upstream}</span>
              </div>
            )}
          </section>

          {incoming.length > 0 && (
            <section className="td-section">
              <h4>
                To pull <span className="behind">↓{p.branch.behind}</span>
              </h4>
              {incoming.map((c) => (
                <CommitRow key={c.hash} c={c} />
              ))}
              {p.branch.behind > incoming.length && <div className="td-more muted">+{p.branch.behind - incoming.length} more</div>}
            </section>
          )}

          <section className="td-section">
            <h4>
              Local changes
              <span className="spacer" />
              {(d.insertions > 0 || d.deletions > 0) && (
                <span className="td-lines">
                  <span className="st-added">+{d.insertions}</span> <span className="st-conflict">−{d.deletions}</span>
                </span>
              )}
              {anyChanges && (
                <button
                  className={`td-since ${since > 0 ? "on" : ""}`}
                  title="Show only files changed (modified, created or deleted) since a moment"
                  aria-expanded={picking}
                  onClick={() => onPick(!picking)}
                >
                  <Filter size={11} />
                  {since > 0 ? `Since ${formatSince(since)}` : "All"}
                </button>
              )}
            </h4>
            {picking && (
              <div className="td-since-choices" role="group" aria-label="Show files changed since">
                <button className={since === 0 ? "on" : ""} onClick={() => onSince(null)}>
                  All
                </button>
                {SINCE_PRESETS.map((s) => (
                  <button key={s.short} title={s.label} onClick={() => onSince(s.at())}>
                    {s.short}
                  </button>
                ))}
              </div>
            )}
            {files.length === 0 ? (
              <div className="muted">{since > 0 && anyChanges ? `No files changed since ${formatSince(since)}` : "No local changes"}</div>
            ) : (
              <>
                <div className="td-row small">
                  {counts.changes > 0 && <span className="st-modified">{counts.changes} changed</span>}
                  {counts.untracked > 0 && <span className="st-untracked">{counts.untracked} new</span>}
                  {counts.conflicts > 0 && <span className="st-conflict">{counts.conflicts} conflicts</span>}
                </div>
                {listed.map((f) => (
                  <FileRow key={f.path} path={f.path} status={f.status} />
                ))}
                {files.length > COLLAPSED_FILES && (
                  <button className="link td-toggle" onClick={() => onExpand(!expanded)}>
                    {expanded ? "Show less" : `Show all ${files.length + d.moreFiles} files`}
                  </button>
                )}
                {expanded && hidden > 0 && <div className="td-more muted">+{hidden} more</div>}
              </>
            )}
            {since > 0 && d.olderFiles > 0 && (
              <div className="small muted">
                {d.olderFiles} older {d.olderFiles === 1 ? "file" : "files"} hidden ·{" "}
                <button className="link small" onClick={() => onSince(null)}>
                  Show all
                </button>
              </div>
            )}
          </section>

          <section className="td-section">
            <h4>
              Recent commits
              <span className="spacer" />
              {p.branch.ahead > 0 && <span className="ahead">↑{p.branch.ahead} to push</span>}
            </h4>
            {recent.length === 0 ? (
              <div className="muted">No commits yet</div>
            ) : (
              recent.map((c) => <CommitRow key={c.hash} c={c} unpushed={unpushed.has(c.hash)} />)
            )}
          </section>

          {d.lastStash && (
            <section className="td-section">
              <h4>
                Stashes <span className="muted">{d.stashes}</span>
              </h4>
              <div className="td-row small">
                <span className="td-ellipsis">{d.lastStash.message}</span>
                <span className="spacer" />
                <span className="muted td-nowrap">{relativeTime(d.lastStash.time)}</span>
              </div>
            </section>
          )}
        </>
      )}
      </div>
    </>
  );
}

function FileRow({ path, status }: { path: string; status: string }) {
  const name = baseName(path);
  const dir = path.slice(0, path.length - name.length).replace(/\/$/, "");
  return (
    <div className="td-row td-file">
      <span className={`td-letter st-${status}`}>{STATUS_LETTER[status] ?? "?"}</span>
      <FileIcon path={name} size={14} />
      <span className={`td-nowrap st-${status}`}>{name}</span>
      {dir && <span className="td-ellipsis muted small">{dir}</span>}
    </div>
  );
}

function CommitRow({ c, unpushed = false }: { c: CommitInfo; unpushed?: boolean }) {
  return (
    <div className="td-commit">
      <div className="td-row">
        {unpushed && <span className="ahead" title="Not pushed">↑</span>}
        <span className="td-ellipsis">{c.subject}</span>
      </div>
      <div className="td-row small muted">
        <span className="td-ellipsis">{c.author}</span>
        <span className="td-nowrap">{relativeTime(c.time)}</span>
        <span className="spacer" />
        <code className="td-hash">{c.hash.slice(0, 7)}</code>
      </div>
    </div>
  );
}
