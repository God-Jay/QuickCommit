import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { LogRow, Ref } from "../../../bindings/quickcommit/internal/git/models";
import { formatDate } from "../../format";
import { usePersistentState } from "../../util";
import { GraphCell, type GraphHit, graphWidth } from "./Graph";
import { ROW_HEIGHT } from "./model";
import type { LogData } from "./useLogData";

const OVERSCAN = 10;
const MAX_LANES = 24;
// Row layout (log.css .lg-row): columns are GAP apart, the last ends PAD_RIGHT from the edge.
const GAP = 10;
const PAD_RIGHT = 10;
const MIN_COLUMN = 40;
const MIN_SUBJECT = 120;

type ColumnId = "author" | "date" | "hash";
const COLUMNS: ColumnId[] = ["author", "date", "hash"];
const DEFAULT_WIDTHS: Record<ColumnId, number> = { author: 150, date: 140, hash: 72 };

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
  const [width, setWidth] = useState(800);
  const [savedWidths, setWidths] = usePersistentState<Record<ColumnId, number>>("qc.log.columnWidths", DEFAULT_WIDTHS);
  const widths = { ...DEFAULT_WIDTHS, ...savedWidths };
  const [dragging, setDragging] = useState<ColumnId | null>(null);
  const total = data.query?.total ?? 0;
  const email = (data.query?.userEmail ?? "").toLowerCase();
  const head = data.query?.headHash ?? "";

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setHeight(el.clientHeight);
      setWidth(el.clientWidth);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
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

  // Column boundaries: like the IntelliJ Log, drag the edge between two
  // columns anywhere in the table. The subject takes the remaining space.
  const fixed = COLUMNS.reduce((sum, c) => sum + widths[c] + GAP, 0);
  const boundaries: { id: ColumnId; x: number }[] = [];
  {
    let right = width - PAD_RIGHT;
    for (const id of [...COLUMNS].reverse()) {
      right -= widths[id];
      boundaries.unshift({ id, x: right - GAP / 2 });
      right -= GAP;
    }
  }
  const startResize = (id: ColumnId, e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const start = widths[id];
    // The subject keeps at least MIN_SUBJECT.
    const maxW = Math.max(MIN_COLUMN, width - PAD_RIGHT - gw - GAP - MIN_SUBJECT - (fixed - widths[id] - GAP) - GAP);
    const move = (ev: MouseEvent) => {
      const w = Math.round(Math.max(MIN_COLUMN, Math.min(maxW, start - (ev.clientX - startX))));
      setWidths({ ...widths, [id]: w });
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
      setDragging(null);
    };
    document.body.classList.add("resizing");
    setDragging(id);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const columns = `${gw}px minmax(0, 1fr) ${COLUMNS.map((c) => `${widths[c]}px`).join(" ")}`;

  return (
    <div className="lg-table-wrap">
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
                style={{ top: i * ROW_HEIGHT, height: ROW_HEIGHT, gridTemplateColumns: columns }}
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
                      <span className="lg-subject-text" title={c.subject}>
                        {c.subject}
                      </span>
                      {(c.refs?.length ?? 0) > 0 && (
                        <span className="lg-refs">
                          {c.refs!.map((r) => (
                            <LogRefLabel key={`${r.kind}:${r.name}`} refInfo={r} />
                          ))}
                        </span>
                      )}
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
      {total > 0 &&
        boundaries.map((b) => (
          <div
            key={b.id}
            className={`lg-col-resizer ${dragging === b.id ? "active" : ""}`}
            style={{ left: b.x - 3 }}
            onMouseDown={(e) => startResize(b.id, e)}
            onDoubleClick={() => setWidths({ ...widths, [b.id]: DEFAULT_WIDTHS[b.id] })}
            title="Drag to resize; double-click to reset"
          />
        ))}
    </div>
  );
});

/** A branch or tag after a commit's subject, as in the IntelliJ Log: a coloured tag and the name. */
function LogRefLabel({ refInfo: r }: { refInfo: Ref }) {
  return (
    <span className={`lg-ref lg-ref-${r.kind} ${r.current ? "current" : ""}`} title={r.current ? `${r.name} (current branch)` : r.name}>
      <svg className="lg-ref-icon" width={13} height={13} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
        <path d="M1.8 8.6V2.6a.8.8 0 0 1 .8-.8h6l5.6 5.6a.8.8 0 0 1 0 1.1l-4.9 4.9a.8.8 0 0 1-1.1 0z" />
        <circle cx="5" cy="5" r="1.1" />
      </svg>
      <span className="lg-ref-name">{r.name}</span>
    </span>
  );
}

export function RefLabel({ refInfo: r }: { refInfo: Ref }) {
  return (
    <span className={`ref ref-${r.kind} ${r.current ? "current" : ""}`} title={r.current ? `${r.name} (current branch)` : r.name}>
      {r.name}
    </span>
  );
}
