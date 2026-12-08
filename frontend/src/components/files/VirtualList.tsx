import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const OVERSCAN = 8;

export interface VirtualListHandle {
  /** Scrolls the row into view (no-op when visible). */
  scrollToIndex: (i: number, center?: boolean) => void;
  focus: () => void;
}

interface Props {
  count: number;
  rowHeight: number;
  renderRow: (index: number, style: React.CSSProperties) => ReactNode;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onScrollEnd?: () => void;
  tabIndex?: number;
  role?: string;
  ariaLabel?: string;
}

/** Fixed-height rows, only the visible ones rendered. */
export const VirtualList = forwardRef<VirtualListHandle, Props>(function VirtualList(
  { count, rowHeight, renderRow, className, onKeyDown, onScrollEnd, tabIndex = 0, role, ariaLabel },
  ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);

  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    const ro = new ResizeObserver(() => setHeight(node.clientHeight));
    ro.observe(node);
    setHeight(node.clientHeight);
    return () => ro.disconnect();
  }, []);

  useImperativeHandle(ref, () => ({
    scrollToIndex(i, center) {
      const node = el.current;
      if (!node || i < 0) return;
      const top = i * rowHeight;
      if (center) node.scrollTop = Math.max(0, top - node.clientHeight / 2);
      else if (top < node.scrollTop) node.scrollTop = top;
      else if (top + rowHeight > node.scrollTop + node.clientHeight) node.scrollTop = top + rowHeight - node.clientHeight;
    },
    focus() {
      el.current?.focus();
    },
  }));

  const endRef = useRef(onScrollEnd);
  endRef.current = onScrollEnd;
  useEffect(() => {
    if (endRef.current && count > 0 && scrollTop + height >= count * rowHeight - rowHeight * 4) endRef.current();
  }, [scrollTop, height, count, rowHeight]);

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const last = Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + OVERSCAN);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    rows.push(renderRow(i, { position: "absolute", left: 0, right: 0, top: i * rowHeight, height: rowHeight }));
  }
  return (
    <div
      ref={el}
      className={`hf-vlist ${className ?? ""}`}
      tabIndex={tabIndex}
      role={role}
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ height: count * rowHeight, position: "relative", minWidth: "100%" }}>{rows}</div>
    </div>
  );
});

/** Moves a selection index with the arrow, page and home/end keys. Returns the new index or null. */
export function listKeyNav(e: React.KeyboardEvent, index: number, count: number, page = 10): number | null {
  if (count === 0) return null;
  let next: number;
  switch (e.key) {
    case "ArrowDown":
      next = index < 0 ? 0 : index + 1;
      break;
    case "ArrowUp":
      next = index < 0 ? 0 : index - 1;
      break;
    case "PageDown":
      next = index + page;
      break;
    case "PageUp":
      next = index - page;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = count - 1;
      break;
    default:
      return null;
  }
  e.preventDefault();
  return Math.max(0, Math.min(count - 1, next));
}
