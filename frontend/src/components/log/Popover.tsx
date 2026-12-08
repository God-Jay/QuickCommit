import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "../../icons";

/**
 * A toolbar button that opens a small panel under it. Clicking outside or
 * Esc closes it.
 */
export function PopoverButton({
  label,
  title,
  active,
  children,
  className = "",
}: {
  label: ReactNode;
  title?: string;
  active?: boolean;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = panel.current?.offsetWidth ?? 260;
    setPos({ left: Math.max(4, Math.min(r.left, window.innerWidth - w - 8)), top: r.bottom + 2 });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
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

  return (
    <>
      <button ref={btn} className={`lg-filter-btn ${active ? "active" : ""} ${className}`} title={title} onClick={() => setOpen(!open)}>
        {label}
        <span className="caret">
          <ChevronDown size={11} />
        </span>
      </button>
      {open && (
        <div ref={panel} className="lg-popover" style={{ left: pos.left, top: pos.top }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </>
  );
}
