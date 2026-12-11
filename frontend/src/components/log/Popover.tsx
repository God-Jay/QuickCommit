import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Chevron, ChevronDown, Close } from "../../icons";

/**
 * A panel under an anchor: placed below it (kept inside the window), closed
 * by a click outside both or by Esc.
 */
function usePopover<A extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const anchor = useRef<A>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const w = panel.current?.offsetWidth ?? 260;
    setPos({ left: Math.max(4, Math.min(r.left, window.innerWidth - w - 8)), top: r.bottom + 2 });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return { open, setOpen, anchor, panel, pos };
}

/**
 * A toolbar button that opens a small panel under it. Clicking outside or
 * Esc closes it. While active, a × in place of the arrow runs onClear.
 */
export function PopoverButton({
  label,
  title,
  active,
  onClear,
  children,
  className = "",
}: {
  label: ReactNode;
  title?: string;
  active?: boolean;
  onClear?: () => void;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const { open, setOpen, anchor, panel, pos } = usePopover<HTMLSpanElement>();
  const clearable = !!active && !!onClear;

  return (
    <>
      <span ref={anchor} className={`lg-filter-btn ${active ? "active" : ""} ${className}`}>
        <button className="lg-filter-main" title={title} onClick={() => setOpen(!open)}>
          {label}
          {!clearable && (
            <span className="caret">
              <ChevronDown size={11} />
            </span>
          )}
        </button>
        {clearable && (
          <button
            className="lg-filter-clear"
            title="Clear filter"
            aria-label="Clear filter"
            onClick={() => {
              setOpen(false);
              onClear!();
            }}
          >
            <Close size={10} />
          </button>
        )}
      </span>
      {open && (
        <div ref={panel} className="lg-popover" style={{ left: pos.left, top: pos.top }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </>
  );
}

/**
 * The › at the end of a toolbar row that is too narrow: its panel holds the
 * items that didn't fit, in a row (as GoLand's Log filters do).
 */
export function OverflowButton({ title, children }: { title: string; children: ReactNode }) {
  const { open, setOpen, anchor, panel, pos } = usePopover<HTMLButtonElement>();
  return (
    <>
      <button ref={anchor} className={`icon-btn lg-overflow-btn ${open ? "active" : ""}`} title={title} aria-label={title} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron size={12} />
      </button>
      {open && (
        <div ref={panel} className="lg-popover lg-overflow-panel" style={{ left: pos.left, top: pos.top }}>
          {children}
        </div>
      )}
    </>
  );
}
