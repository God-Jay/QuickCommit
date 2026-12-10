import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { RepoChanged, TrayDetails as TrayDetailsEvent } from "../../bindings/events";
import { ProjectService, WindowService, type ProjectDetails, type TrayDetailsRequest } from "../../bindings/quickcommit";
import type { CommitInfo } from "../../bindings/quickcommit/internal/git/models";
import { BranchStatus } from "../components/BranchStatus";
import { STATE_LABEL, baseName, relativeTime, shortPath } from "../format";

const STATUS_LETTER: Record<string, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U", conflict: "C" };

/**
 * The details window beside the menu bar panel: more about the project the
 * pointer rests on. This page draws the card and reports its height; the
 * backend fits the transparent window around it, level with the project's
 * row, and shows it.
 */
export function TrayDetails() {
  const [shown, setShown] = useState<{ root: string; details: ProjectDetails } | null>(null);
  const cache = useRef(new Map<string, ProjectDetails>());
  const want = useRef(""); // the project asked for; "" once the details hide
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const load = async (root: string) => {
      const details = await ProjectService.Details(root);
      cache.current.set(root, details);
      // Only draw it if that project is still the one asked for.
      if (want.current === root) setShown({ root, details });
    };
    const offRequest = Events.On(TrayDetailsEvent, (ev) => {
      const root = (ev.data as TrayDetailsRequest).root;
      want.current = root;
      if (!root) return;
      // Show what we have at once and refresh it behind.
      const cached = cache.current.get(root);
      if (cached) setShown({ root, details: cached });
      load(root);
    });
    const offRepo = Events.On(RepoChanged, (ev) => {
      const root = ev.data?.root;
      if (!root) return;
      cache.current.delete(root);
      if (want.current === root) load(root);
    });
    return () => {
      offRequest();
      offRepo();
    };
  }, []);

  // Report the card's height whenever it is drawn, so the backend can fit
  // the window to it and show it. Don't wait for an animation frame here:
  // WebKit doesn't run requestAnimationFrame in a hidden window.
  useLayoutEffect(() => {
    const el = card.current;
    if (!shown || !el) return;
    WindowService.ShowTrayDetails(shown.root, Math.ceil(el.getBoundingClientRect().height));
  }, [shown]);

  if (!shown) return null;
  return (
    <div ref={card} className="tray-details-card">
      <DetailsBody details={shown.details} />
    </div>
  );
}

function DetailsBody({ details: d }: { details: ProjectDetails }) {
  const p = d.summary;
  const files = d.files ?? [];
  const incoming = d.incoming ?? [];
  const recent = d.recent ?? [];
  const unpushed = new Set(d.unpushed ?? []);
  return (
    <>
      <header className="td-head">
        <div className="td-title">
          <strong>{p.name}</strong>
          {p.state && <span className="state-badge">{STATE_LABEL[p.state] ?? p.state}</span>}
        </div>
        <div className="td-path muted">{shortPath(p.root)}</div>
      </header>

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
            <div className="td-row small muted">
              {p.branch.upstream && <span className="td-ellipsis">Tracks {p.branch.upstream}</span>}
              <span className="spacer" />
              <span>{d.lastFetch ? `Fetched ${relativeTime(d.lastFetch)}` : "Never fetched"}</span>
            </div>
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
            </h4>
            {files.length === 0 ? (
              <div className="muted">No local changes</div>
            ) : (
              <>
                <div className="td-row small">
                  {p.changes > 0 && <span className="st-modified">{p.changes} changed</span>}
                  {p.untracked > 0 && <span className="st-untracked">{p.untracked} new</span>}
                  {p.conflicts > 0 && <span className="st-conflict">{p.conflicts} conflicts</span>}
                </div>
                {files.map((f) => (
                  <FileRow key={f.path} path={f.path} status={f.status} />
                ))}
                {d.moreFiles > 0 && <div className="td-more muted">+{d.moreFiles} more</div>}
              </>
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
    </>
  );
}

function FileRow({ path, status }: { path: string; status: string }) {
  const name = baseName(path);
  const dir = path.slice(0, path.length - name.length).replace(/\/$/, "");
  return (
    <div className="td-row td-file">
      <span className={`td-letter st-${status}`}>{STATUS_LETTER[status] ?? "?"}</span>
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
