import { useCallback, useEffect, useState } from "react";
import { GitService } from "../../bindings/quickcommit";
import type { CommitInfo, Ref } from "../../bindings/quickcommit/internal/git/models";
import { useRepoChanged } from "../api";
import { formatDate } from "../format";
import { Refresh } from "../icons";
import { errorMessage } from "../util";

/**
 * The Git tool window's Log tab. For now a plain list of the newest commits
 * of all branches; the graph, filters and details pane come with M2.
 */
export function LogView({ root, visible }: { root: string; visible: boolean }) {
  const [commits, setCommits] = useState<CommitInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCommits((await GitService.Log(root, 500)) ?? []);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root]);

  useEffect(() => {
    if (visible) load();
  }, [visible, load]);
  useRepoChanged(root, () => visible && load());

  return (
    <div className="log">
      <div className="toolbar">
        <span className="tool-title">Log</span>
        <button className="icon-btn" title="Refresh" onClick={load}>
          <Refresh />
        </button>
        <span className="muted log-note">All branches · newest {commits?.length ?? 0} commits</span>
      </div>
      {error ? (
        <div className="empty error-text">{error}</div>
      ) : commits && commits.length === 0 ? (
        <div className="empty">No commits yet</div>
      ) : (
        <div className="log-table" role="table">
          {commits?.map((c) => (
            <div
              key={c.hash}
              role="row"
              className={`log-row ${selected === c.hash ? "selected" : ""}`}
              onMouseDown={() => setSelected(c.hash)}
            >
              <span className="log-subject">
                {(c.refs ?? []).map((r) => (
                  <RefLabel key={`${r.kind}:${r.name}`} refInfo={r} />
                ))}
                <span title={c.subject}>{c.subject}</span>
              </span>
              <span className="log-author" title={c.email}>
                {c.author}
              </span>
              <span className="log-date">{formatDate(c.time)}</span>
              <span className="log-hash">{c.hash.slice(0, 8)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RefLabel({ refInfo: r }: { refInfo: Ref }) {
  return (
    <span className={`ref ref-${r.kind} ${r.current ? "current" : ""}`} title={r.current ? `${r.name} (current branch)` : r.name}>
      {r.name}
    </span>
  );
}
