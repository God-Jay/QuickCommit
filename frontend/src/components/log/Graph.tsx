import { memo } from "react";
import type { GraphEdge, GraphRow, GraphTarget } from "../../../bindings/quickcommit/internal/git/models";
import { ROW_HEIGHT } from "./model";

// Sizes of IntelliJ's PaintParameters (for 22px rows), scaled to ROW_HEIGHT.
const scale = (v: number) => (v * ROW_HEIGHT) / 22;
const ELEMENT_WIDTH = Math.floor(scale(16));
const PAD = 4;
const RADIUS = scale(4);
const LINE = scale(1.5);
const SELECTED_LINE = Math.max(scale(2.5), LINE + 1);
const HEAD_OUTER = scale(6);
const HEAD_DELTA = scale(2);
const ARROW_GAP = RADIUS / 2 + 1;
const ARROW_LEN = 0.3 * ROW_HEIGHT;
const ARROW_COS = Math.sqrt(0.7);
const ARROW_SIN = Math.sqrt(0.3);
const HIT_WIDTH = 8;

const H = ROW_HEIGHT;
const MID = H / 2;
const cx = (pos: number) => PAD + ELEMENT_WIDTH * pos + ELEMENT_WIDTH / 2;

export function graphWidth(columns: number): number {
  return PAD * 2 + Math.max(1, columns) * ELEMENT_WIDTH;
}

// Colours of IntelliJ's DefaultColorGenerator: the hue comes from the colour
// id, saturation and brightness from the theme (--lg-w/--lg-b, as HWB).
const hues = new Map<number, number>();
function hueOf(id: number): number {
  const fix = (n: number) => Math.abs(n % 100) + 70;
  const r = fix((Math.imul(id, 200) + 30) | 0);
  const g = fix((Math.imul(id, 130) + 50) | 0);
  const b = fix((Math.imul(id, 90) + 100) | 0);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  let h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
export function graphColor(id: number): string {
  if (id === 0) return "var(--lg-default)";
  let h = hues.get(id);
  if (h === undefined) {
    h = Math.round(hueOf(id) * 10) / 10;
    hues.set(id, h);
  }
  return `hwb(${h} var(--lg-w) var(--lg-b))`;
}

/** A graph element under the mouse. */
export interface GraphHit {
  key: string;
  /** Node or edge, for hovering and clicking; absent for arrows. */
  target?: GraphTarget;
  /** Arrows of cut edges jump to this row. */
  jump?: number;
}

function edgeHit(e: GraphEdge): GraphHit {
  if (e.arrow) return { key: `a:${e.upRow}:${e.downRow}:${e.up}`, jump: e.up ? e.upRow : e.downRow };
  return { key: `e:${e.upRow}:${e.downRow}:${e.dotted}`, target: { up: e.upRow, down: e.downRow, dotted: e.dotted } };
}

/** The geometry of a half-line: to the centre of the other row, clipped by the cell. */
function edgeLine(e: GraphEdge): { x1: number; y1: number; x2: number; y2: number; len: number } {
  const x1 = cx(e.pos);
  if (e.arrow) return { x1, y1: MID, x2: x1, y2: e.up ? ARROW_GAP : H - ARROW_GAP, len: H };
  if (e.pos === e.to) return { x1, y1: MID, x2: x1, y2: e.up ? 0 : H, len: H };
  const x2 = cx(e.to);
  return { x1, y1: MID, x2, y2: e.up ? MID - H : MID + H, len: Math.hypot(x2 - x1, H) };
}

function EdgeShape({ e, stroke, width }: { e: GraphEdge; stroke: string; width: number }) {
  const { x1, y1, x2, y2, len } = edgeLine(e);
  let d = `M${x1} ${y1}L${x2} ${y2}`;
  if (e.arrow) {
    // Two strokes from the tip, back toward the node at ±33°.
    const dy = e.up ? 1 : -1;
    const ax = ARROW_LEN * ARROW_SIN;
    const ay = y2 + dy * ARROW_LEN * ARROW_COS;
    d += `M${x2 - ax} ${ay}L${x2} ${y2}L${x2 + ax} ${ay}`;
  }
  let dash: { strokeDasharray: string; strokeDashoffset: number } | undefined;
  if (e.dotted && !e.arrow) {
    const space = H / 2 - 2;
    const dashLen = len / Math.max(1, Math.floor(len / H)) - space;
    dash = { strokeDasharray: `${dashLen} ${space}`, strokeDashoffset: dashLen / 2 };
  }
  return <path d={d} stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" fill="none" {...dash} />;
}

function NodeShape({ x, head, color, mark }: { x: number; head: boolean; color: string; mark: boolean }) {
  const grow = (SELECTED_LINE - LINE) / 2;
  if (mark) return <circle cx={x} cy={MID} r={(head ? HEAD_OUTER : RADIUS) + grow} fill={color} />;
  if (!head) return <circle cx={x} cy={MID} r={RADIUS} fill={color} />;
  // Ring and dot; the gap shows the row background.
  return (
    <>
      <circle cx={x} cy={MID} r={HEAD_OUTER - HEAD_DELTA / 2} fill="none" stroke={color} strokeWidth={HEAD_DELTA} />
      <circle cx={x} cy={MID} r={HEAD_OUTER - 2 * HEAD_DELTA} fill={color} />
    </>
  );
}

interface CellProps {
  row: GraphRow;
  /** The row's index in the table. */
  index: number;
  width: number;
  head: boolean;
  /** Highlighted rows: their nodes and the edges between them. */
  highlight: Set<number> | null;
  onEnter: (hit: GraphHit) => void;
  onLeave: () => void;
  onHitClick: (hit: GraphHit, index: number, e: React.MouseEvent) => void;
}

/** The commit graph of one row, painted like IntelliJ's SimpleGraphCellPainter. */
export const GraphCell = memo(function GraphCell({ row, index, width, head, highlight, onEnter, onLeave, onHitClick }: CellProps) {
  const edges = row.edges ?? [];
  const nx = cx(row.pos);
  const nodeColor = graphColor(row.color);
  const lit = (e: GraphEdge) => !!highlight && highlight.has(e.upRow) && highlight.has(e.downRow);
  const nodeLit = !!highlight && highlight.has(index);
  const nodeHit: GraphHit = { key: `n:${index}`, target: { up: index, down: -1, dotted: false } };
  const hitProps = (hit: GraphHit) => ({
    className: "lg-hit",
    onMouseEnter: () => onEnter(hit),
    onMouseLeave: onLeave,
    onClick: (e: React.MouseEvent) => onHitClick(hit, index, e),
  });
  return (
    <svg className="lg-graph" width={width} height={H}>
      {edges.map((e, i) => !lit(e) && <EdgeShape key={i} e={e} stroke={graphColor(e.color)} width={LINE} />)}
      {!nodeLit && <NodeShape x={nx} head={head} color={nodeColor} mark={false} />}
      {highlight && (
        <>
          {edges.map((e, i) => lit(e) && <EdgeShape key={`m${i}`} e={e} stroke="var(--lg-mark)" width={SELECTED_LINE} />)}
          {nodeLit && <NodeShape x={nx} head={head} color="var(--lg-mark)" mark />}
          {edges.map((e, i) => lit(e) && <EdgeShape key={`s${i}`} e={e} stroke={graphColor(e.color)} width={LINE} />)}
          {nodeLit && <NodeShape x={nx} head={head} color={nodeColor} mark={false} />}
        </>
      )}
      {edges.map((e, i) => {
        const { x1, y1, x2, y2 } = edgeLine(e);
        return <path key={`h${i}`} d={`M${x1} ${y1}L${x2} ${y2}`} stroke="transparent" strokeWidth={HIT_WIDTH} fill="none" {...hitProps(edgeHit(e))} />;
      })}
      <circle cx={nx} cy={MID} r={(head ? HEAD_OUTER : RADIUS) + 2} fill="transparent" {...hitProps(nodeHit)} />
    </svg>
  );
});
