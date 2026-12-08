import { memo } from "react";
import type { GraphRow } from "../../../bindings/quickcommit/internal/git/models";
import { LANE_WIDTH, ROW_HEIGHT } from "./model";

const COLORS = 8;
const EDGE_PASS = 0;
const EDGE_IN = 1;
const PAD = 6;

const x = (lane: number) => PAD + lane * LANE_WIDTH + LANE_WIDTH / 2;
const color = (i: number) => `var(--lg-${((i % COLORS) + COLORS) % COLORS})`;

/** A line from (x1,y1) to (x2,y2), bending smoothly when it changes lane. */
function seg(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  const my = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
}

export function graphWidth(lanes: number): number {
  return PAD * 2 + Math.max(1, lanes) * LANE_WIDTH;
}

/** The commit graph of one row: lines passing by, lines into and out of the node, the node. */
export const GraphCell = memo(function GraphCell({ row, width, head, merge }: { row: GraphRow; width: number; head: boolean; merge: boolean }) {
  const h = ROW_HEIGHT;
  const mid = h / 2;
  const nx = x(row.lane);
  return (
    <svg className="lg-graph" width={width} height={h} aria-hidden="true">
      {(row.edges ?? []).map((e, i) => {
        let d: string;
        if (e.kind === EDGE_PASS) d = seg(x(e.from), 0, x(e.to), h);
        else if (e.kind === EDGE_IN) d = seg(x(e.from), 0, nx, mid);
        else d = seg(nx, mid, x(e.to), h);
        return <path key={i} d={d} stroke={color(e.color)} strokeWidth={1.6} fill="none" />;
      })}
      {head && <circle cx={nx} cy={mid} r={6} fill="none" stroke={color(row.color)} strokeWidth={1.4} />}
      {merge ? (
        <circle cx={nx} cy={mid} r={3.4} fill="var(--panel)" stroke={color(row.color)} strokeWidth={1.8} />
      ) : (
        <circle cx={nx} cy={mid} r={3.6} fill={color(row.color)} />
      )}
    </svg>
  );
});
