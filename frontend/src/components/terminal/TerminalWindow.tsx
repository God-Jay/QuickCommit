import { useEffect, useLayoutEffect, useRef } from "react";
import { Close, Plus } from "../../icons";
import { showContextMenu } from "../../ui/ContextMenu";
import { isMac } from "../../util";
import { attachSession, closeSession, copySelection, newSession, pasteInto, selectSession, updateThemes, useTerminals } from "./store";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";

interface Props {
  root: string;
  /** The project's tab is showing (and so is this window). */
  active: boolean;
  dark: boolean;
}

/** The Terminal tool window: the project's shells, one per tab, as in GoLand. */
export function TerminalWindow({ root, active, dark }: Props) {
  const { sessions, active: activeId } = useTerminals(root);
  const current = sessions.find((s) => s.id === activeId) ?? null;
  const body = useRef<HTMLDivElement>(null);

  // Opening the window with no tabs starts one in the project root (once per opening,
  // so closing the last tab doesn't start another).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!active || autoStarted.current) return;
    autoStarted.current = true;
    if (sessions.length === 0) newSession(root, "");
  }, [active, root, sessions.length]);

  // Show the current tab's terminal, fitted to the window, and keep it fitted.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !current) return;
    attachSession(current, el);
    if (active) current.term.focus();
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => attachSession(current, el));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [current, active]);

  useEffect(() => updateThemes(root), [root, dark]);

  const menu = (e: React.MouseEvent) => {
    if (!current) return;
    const s = current;
    showContextMenu(e, [
      { label: "Copy", shortcut: isMac ? "⌘C" : "Ctrl+Shift+C", disabled: !s.term.hasSelection(), onClick: () => copySelection(s) },
      { label: "Paste", shortcut: isMac ? "⌘V" : "Ctrl+Shift+V", disabled: s.failed, onClick: () => pasteInto(s) },
      { label: "Select All", onClick: () => s.term.selectAll() },
      { label: "Clear Buffer", onClick: () => s.term.clear() },
      { separator: true },
      { label: "New Tab", onClick: () => newSession(root, "") },
      { label: "Close Tab", onClick: () => closeSession(root, s.id) },
    ]);
    s.term.focus();
  };

  return (
    <div className="terminal-window">
      <div className="toolbar terminal-toolbar">
        <span className="tool-title">Terminal</span>
        <div className="terminal-tabs" role="tablist">
          {sessions.map((s) => (
            <div
              key={s.id}
              role="tab"
              aria-selected={s.id === activeId}
              className={`terminal-tab ${s.id === activeId ? "active" : ""}`}
              title={s.path ? `${root}/${s.path}` : root}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeSession(root, s.id);
                }
              }}
              onClick={() => selectSession(root, s.id)}
            >
              <span className="terminal-tab-name">{s.title}</span>
              <button
                className="terminal-tab-close"
                title="Close Tab"
                aria-label={`Close ${s.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeSession(root, s.id);
                }}
              >
                <Close size={10} />
              </button>
            </div>
          ))}
        </div>
        <button className="icon-btn" title="New Tab" aria-label="New terminal tab" onClick={() => newSession(root, "")}>
          <Plus size={13} />
        </button>
      </div>
      <div className="terminal-body" ref={body} onContextMenu={menu} />
    </div>
  );
}
