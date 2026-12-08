import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { LogRow, Ref } from "../../../bindings/quickcommit/internal/git/models";
import { formatDate } from "../../format";
import { GraphCell, type GraphHit, graphWidth } from "./Graph";
import { ROW_HEIGHT } from "./model";
import type { LogData } from "./useLogData";

const OVERSCAN = 10;
const MAX_LANES = 24;

export interface LogTableHandle {
  scrollToRow(i: number): void;
  focus(): void;
  pageRows(): number;
}

interface Props {
  data: LogData;
  selected: Set<string>;
  focusIndex: number;
  onRowMouseDown: (index: number, row: LogRow | undefined, e: React.MouseEvent) => void;
  onRowContextMenu: (index: number, row: LogRow, e: React.MouseEvent) => void;
  onRowDoubleClick: (index: number, row: LogRow) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  /** An arrow of a cut edge was clicked: go to the row at its other end. */
  onJump: (index: number) => void;
  /** Collapsing hid the clicked commit: select this one instead. */
  onSelectHash: (hash: string) => void;
}

interface Hover {
  key: string;
  rows: Set<number> | null;
  clickable: boolean;
}

/** The virtualized commit table: graph, subject with ref labels, author, date, hash. */
export const LogTable = forwardRef<LogTableHandle, Props>(function LogTable(
  { data, selected, focusIndex, onRowMouseDown, onRowContextMenu, onRowDoubleClick, onKeyDown, onJump, onSelectHash },
  handle,
) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const total = data.query?.total ?? 0;
  const email = (data.query?.userEmail ?? "").toLowerCase();
  const head = data.query?.headHash ?? "";

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useImperativeHandle(handle, () => ({
    scrollToRow(i: number) {
      const el = ref.current;
      if (!el) return;
      const top = i * ROW_HEIGHT;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
        // Far away: centre it; just below: scroll by a row.
        el.scrollTop = top - el.scrollTop > el.clientHeight * 2 ? top - el.clientHeight / 2 : top + ROW_HEIGHT - el.clientHeight;
      }
    },
    focus() {
      ref.current?.focus();
    },
    pageRows() {
      return Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    },
  }));

  // Graph hover: like the IntelliJ Log, the branch fragment under the mouse
  // is highlighted and a click collapses it (or expands a dotted edge).
  const [hover, setHover] = useState<Hover | null>(null);
  const hoverKey = useRef<string | null>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const qid = data.query?.id;
  useEffect(() => {
    hoverKey.current = null;
    setHover(null);
  }, [qid]);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  const { graphHover, graphClick, apply } = data;
  const callbacks = useRef({ onJump, onSelectHash });
  callbacks.current = { onJump, onSelectHash };
  const onGraphEnter = useCallback(
    (hit: GraphHit) => {
      window.clearTimeout(leaveTimer.current);
      if (hoverKey.current === hit.key) return;
      hoverKey.current = hit.key;
      if (!hit.target) {
        setHover({ key: hit.key, rows: null, clickable: true });
        return;
      }
      setHover(null);
      graphHover(hit.target).then((rows) => {
        if (hoverKey.current !== hit.key) return;
        setHover({ key: hit.key, rows: rows.length ? new Set(rows) : null, clickable: rows.length > 0 });
      });
    },
    [graphHover],
  );
  const onGraphLeave = useCallback(() => {
    window.clearTimeout(leaveTimer.current);
    // Moving between the halves of one line leaves one cell and enters the next.
    leaveTimer.current = window.setTimeout(() => {
      hoverKey.current = null;
      setHover(null);
    }, 40);
  }, []);
  const onHitClick = useCallback(
    async (hit: GraphHit, index: number, e: React.MouseEvent) => {
      if (e.detail > 1) return; // a double click opens the details
      if (hit.jump !== undefined) return callbacks.current.onJump(hit.jump);
      if (!hit.target) return;
      const res = await graphClick(index, hit.target);
      if (!res?.changed) return;
      if (res.select) callbacks.current.onSelectHash(res.select);
      apply(res.query);
    },
    [graphClick, apply],
  );

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(total - 1, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const { ensure } = data;
  useEffect(() => {
    if (total > 0) ensure(first, last);
  }, [first, last, total, ensure, data.query?.id]);

  // The graph column fits the widest row on screen.
  let lanes = 1;
  const visible: { i: number; row: LogRow | undefined }[] = [];
  for (let i = first; i <= last; i++) {
    const row = data.rowAt(i);
    visible.push({ i, row });
    if (row) lanes = Math.max(lanes, row.graph.width);
  }
  const gw = graphWidth(Math.min(lanes, MAX_LANES));

  return (
    <div
      ref={ref}
      className={`lg-table ${hover?.clickable ? "graph-hot" : ""}`}
      tabIndex={0}
      role="grid"
      aria-rowcount={total}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div style={{ height: total * ROW_HEIGHT, position: "relative" }}>
        {visible.map(({ i, row }) => {
          const c = row?.commit;
          const isSel = !!c && selected.has(c.hash);
          return (
            <div
              key={i}
              role="row"
              aria-selected={isSel}
              className={`lg-row ${isSel ? "selected" : ""} ${i === focusIndex ? "focused" : ""} ${row?.onHead ? "on-head" : ""}`}
              style={{ top: i * ROW_HEIGHT, height: ROW_HEIGHT, gridTemplateColumns: `${gw}px minmax(0, 1fr) 150px 140px 72px` }}
              onMouseDown={(e) => e.button === 0 && onRowMouseDown(i, row, e)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (row) onRowContextMenu(i, row, e);
              }}
              onDoubleClick={() => row && onRowDoubleClick(i, row)}
            >
              {row && c ? (
                <>
                  <span className="lg-graph-cell">
                    <GraphCell
                      row={row.graph}
                      index={i}
                      width={gw}
                      head={c.hash === head}
                      highlight={hover?.rows ?? null}
                      onEnter={onGraphEnter}
                      onLeave={onGraphLeave}
                      onHitClick={onHitClick}
                    />
                  </span>
                  <span className="lg-subject">
                    {(c.refs ?? []).map((r) => (
                      <RefLabel key={`${r.kind}:${r.name}`} refInfo={r} />
                    ))}
                    <span className="lg-subject-text" title={c.subject}>
                      {c.subject}
                    </span>
                  </span>
                  <span className={`lg-author ${email && c.email.toLowerCase() === email ? "mine" : ""}`} title={`${c.author} <${c.email}>`}>
                    {c.author}
                  </span>
                  <span className="lg-date">{formatDate(c.time)}</span>
                  <span className="lg-hash">{c.hash.slice(0, 8)}</span>
                </>
              ) : (
                <span className="lg-placeholder" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});

export function RefLabel({ refInfo: r }: { refInfo: Ref }) {
  return (
    <span className={`ref ref-${r.kind} ${r.current ? "current" : ""}`} title={r.current ? `${r.name} (current branch)` : r.name}>
      {r.name}
    </span>
  );
}
