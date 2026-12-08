import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { ToolsService } from "../../../bindings/quickcommit";
import type { CommandRecord } from "../../../bindings/quickcommit/internal/git/models";
import { ConsoleCommands } from "../../../bindings/events";
import "./tools.css";

const MAX = 1000;

/** Per project: hide commands older than this (Clear). Survives closing the tool window. */
const clearedAt = new Map<string, number>();

const inRoot = (dir: string, root: string) => dir === root || dir.startsWith(root + "/");

function quote(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** The Console tool window: every git command QuickCommit ran in this project. */
export function ConsoleWindow({ root }: { root: string }) {
  const [records, setRecords] = useState<CommandRecord[]>([]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [filter, setFilter] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    const since = () => clearedAt.get(root) ?? 0;
    ToolsService.Commands(root).then((r) => setRecords((r ?? []).filter((x) => x.time >= since()).slice(-MAX)));
    return Events.On(ConsoleCommands, (ev) => {
      const mine = (ev.data ?? []).filter((r) => inRoot(r.dir, root) && r.time >= since());
      if (mine.length) setRecords((l) => [...l, ...mine].slice(-MAX));
    });
  }, [root]);

  // Follow new commands while scrolled to the bottom.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [records]);

  const clear = () => {
    clearedAt.set(root, Date.now());
    setRecords([]);
    setOpen(new Set());
  };

  const q = filter.trim().toLowerCase();
  const shown = records
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (!errorsOnly || r.exitCode !== 0) && (!q || (r.args ?? []).join(" ").toLowerCase().includes(q)));

  return (
    <div className="console-window">
      <div className="toolbar">
        <span className="tool-title">Console</span>
        <input className="input console-filter" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="toggle small">
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> Failed only
        </label>
        <span className="spacer" />
        <span className="muted small">{records.length} commands</span>
        <button className="tool-btn" onClick={clear} disabled={records.length === 0}>
          Clear
        </button>
      </div>
      <div
        className="console-list"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {shown.length === 0 && <div className="empty tools-empty">No git commands yet</div>}
        {shown.map(({ r, i }) => {
          const expanded = open.has(i);
          const failed = r.exitCode !== 0;
          const hasErr = r.stderr.trim() !== "";
          return (
            <div key={i} className={`console-entry ${failed ? "failed" : ""}`}>
              <div
                className={`console-line ${hasErr ? "expandable" : ""}`}
                onClick={() =>
                  hasErr &&
                  setOpen((s) => {
                    const n = new Set(s);
                    if (n.has(i)) n.delete(i);
                    else n.add(i);
                    return n;
                  })
                }
              >
                <span className="console-caret">{hasErr ? (expanded ? "▾" : "▸") : ""}</span>
                <span className="muted console-time">{clock(r.time)}</span>
                <span className="console-cmd" title={(r.args ?? []).join(" ")}>
                  git {(r.args ?? []).map(quote).join(" ")}
                </span>
                <span className="muted console-dur">{r.durationMs} ms</span>
                <span className={`console-exit ${failed ? "st-conflict" : "muted"}`}>{failed ? `exit ${r.exitCode}` : "ok"}</span>
              </div>
              {expanded && <pre className="console-stderr">{r.stderr}</pre>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
