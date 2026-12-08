import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { LogRow, Ref } from "../../../bindings/quickcommit/internal/git/models";
import { formatDate } from "../../format";
import { GraphCell, graphWidth } from "./Graph";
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
}

/** The virtualized commit table: graph, subject with ref labels, author, date, hash. */
export const LogTable = forwardRef<LogTableHandle, Props>(function LogTable(
  { data, selected, focusIndex, onRowMouseDown, onRowContextMenu, onRowDoubleClick, onKeyDown },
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
      className="lg-table"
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
                    <GraphCell row={row.graph} width={gw} head={c.hash === head} merge={(c.parents?.length ?? 0) > 1} />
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
