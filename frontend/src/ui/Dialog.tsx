import { useEffect, useRef, type ReactNode } from "react";
import { createStore } from "./store";

export interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons, right-aligned. The first primary button is triggered by ⌘Enter. */
  footer?: ReactNode;
  width?: number | string;
  height?: number | string;
  /** Fill most of the window (merge tool, interactive rebase). */
  large?: boolean;
}

/**
 * A modal dialog inside the current window. Esc and clicking the backdrop
 * close it (unless something inside handled Esc first, with preventDefault
 * or stopPropagation).
 */
export function Dialog({ title, onClose, children, footer, width = 520, height, large }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // Focus the first input, else the dialog itself.
    const first = ref.current?.querySelector<HTMLElement>("input, textarea, select, [data-autofocus]");
    (first ?? ref.current)?.focus();
    return () => prev?.focus?.();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Esc closes the dialog from anywhere, also from inside an editor. Monaco's
    // text input (a textarea without EditContext, as in WKWebView) cancels
    // every Esc it sees without handling it, so in an editor defaultPrevented
    // means nothing; when Monaco does use the key (closing find, a hover…) it
    // also stops it, and it never gets here.
    const inEditor = !!(e.target as HTMLElement).closest?.(".monaco-editor");
    if (e.key === "Escape" && !e.nativeEvent.isComposing && (inEditor || !e.defaultPrevented)) {
      e.stopPropagation();
      onClose();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      const btn = ref.current?.querySelector<HTMLButtonElement>(".dialog-footer button.primary:not(:disabled)");
      if (btn) {
        e.preventDefault();
        btn.click();
      }
    }
    // Keep shortcuts of the page underneath from firing.
    e.stopPropagation();
  };
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className={`dialog ${large ? "large" : ""}`}
        style={large ? undefined : { width, height }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="dialog-header">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer className="dialog-footer">{footer}</footer>}
      </div>
    </div>
  );
}

type Entry = { id: number; node: ReactNode };
const dialogs = createStore<Entry[]>([]);
let nextId = 1;

/**
 * Opens a dialog imperatively. render gets close(result); the promise
 * resolves with that result (undefined when dismissed). Put state inside the
 * component you render, not in render itself: it runs once.
 *
 *   const name = await openDialog<string>((close) => <NameDialog onDone={close} />);
 */
export function openDialog<T = void>(render: (close: (value?: T) => void) => ReactNode): Promise<T | undefined> {
  return new Promise((resolve) => {
    const id = nextId++;
    const close = (value?: T) => {
      dialogs.set((list) => list.filter((d) => d.id !== id));
      resolve(value);
    };
    dialogs.set((list) => [...list, { id, node: render(close) }]);
  });
}

export function DialogHost() {
  const list = dialogs.use();
  return (
    <>
      {list.map((d) => (
        <div key={d.id}>{d.node}</div>
      ))}
    </>
  );
}
