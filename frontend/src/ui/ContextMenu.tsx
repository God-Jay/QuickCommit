import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createStore } from "./store";

export interface MenuItem {
  label?: string;
  /** Shown on the right, e.g. "⌥⌘Z". Display only. */
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  /** For a choice among the items: true marks the current one. Leave unset on plain items. */
  checked?: boolean;
  separator?: boolean;
  onClick?: () => void;
  submenu?: MenuItem[];
}

interface Open {
  x: number;
  y: number;
  items: MenuItem[];
  minWidth?: number;
}
const menu = createStore<Open | null>(null);

/** Shows a context menu at the mouse position. Falsy entries are skipped. */
export function showContextMenu(
  e: { clientX: number; clientY: number; preventDefault?: () => void },
  items: (MenuItem | false | null | undefined)[],
  opts: { minWidth?: number } = {},
) {
  e.preventDefault?.();
  menu.set({ x: e.clientX, y: e.clientY, items: items.filter(Boolean) as MenuItem[], minWidth: opts.minWidth });
}

export function closeContextMenu() {
  menu.set(null);
}

export function ContextMenuHost() {
  const open = menu.use();
  useEffect(() => {
    if (!open) return;
    const close = () => menu.set(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (!open) return null;
  return <MenuList items={open.items} x={open.x} y={open.y} minWidth={open.minWidth} />;
}

function MenuList({ items, x, y, minWidth }: { items: MenuItem[]; x: number; y: number; minWidth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<{ index: number; x: number; y: number } | null>(null);

  // Keep the menu on screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    });
  }, [x, y]);

  return (
    <div ref={ref} className="context-menu" style={{ left: pos.x, top: pos.y, minWidth }} onMouseDown={(e) => e.stopPropagation()} role="menu">
      {items.map((item, i) =>
        item.separator ? (
          <div key={i} className="menu-sep" role="separator" />
        ) : (
          <div
            key={i}
            role="menuitem"
            aria-disabled={item.disabled}
            className={`menu-item ${item.disabled ? "disabled" : ""} ${item.danger ? "danger" : ""} ${sub?.index === i ? "open" : ""}`}
            onMouseEnter={(e) => {
              if (item.submenu) {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setSub({ index: i, x: r.right - 2, y: r.top - 4 });
              } else setSub(null);
            }}
            onClick={() => {
              if (item.disabled || item.submenu) return;
              menu.set(null);
              item.onClick?.();
            }}
          >
            {item.checked !== undefined && <span className="menu-check">{item.checked ? "✓" : ""}</span>}
            <span className="menu-label">{item.label}</span>
            {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
            {item.submenu && <span className="menu-arrow">›</span>}
          </div>
        ),
      )}
      {sub && items[sub.index]?.submenu && <MenuList items={items[sub.index].submenu!} x={sub.x} y={sub.y} />}
    </div>
  );
}
