import { currentTheme } from "../../theme";
/**
 * Terminal sessions, per project. They live outside React so a session keeps
 * running, with its scrollback, while the Terminal tool window is hidden or
 * another project's tab is showing.
 *
 * Actions:
 *   terminal.open (root, path?)  a new terminal tab in path's folder ("" or none: the project root)
 *   terminal.show (root)         show the Terminal tool window, starting a session if there is none
 */
import { Clipboard, Events } from "@wailsio/runtime";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import { TerminalExit, TerminalOutput } from "../../../bindings/events";
import { TerminalService } from "../../../bindings/quickcommit";
import { registerAction, runAction } from "../../actions";
import { createStore } from "../../ui/store";
import { errorMessage, isMac } from "../../util";

export const TOOL_ID = "terminal";
/** Toggles the Terminal tool window, as in GoLand. It works from inside the terminal too. */
export const TERMINAL_HOTKEY = "alt+f12";

export interface Session {
  id: string;
  root: string;
  /** What was asked for, relative to the root; the backend opens its folder. */
  path: string;
  title: string;
  term: Terminal;
  fit: FitAddon;
  /** The terminal draws into this; it moves between containers as the tool window comes and goes. */
  host: HTMLDivElement;
  opened: boolean;
  started: boolean;
  /** The shell ended right after starting; the tab stays to show why. */
  failed: boolean;
  startedAt: number;
  send: (data: string) => void;
}

export interface RootTerminals {
  sessions: Session[];
  active: string | null;
}

const EMPTY: RootTerminals = { sessions: [], active: null };
const stores = new Map<string, ReturnType<typeof createStore<RootTerminals>>>();
const byId = new Map<string, Session>();

function storeFor(root: string) {
  let s = stores.get(root);
  if (!s) {
    s = createStore<RootTerminals>(EMPTY);
    stores.set(root, s);
  }
  return s;
}

export function useTerminals(root: string): RootTerminals {
  return storeFor(root).use();
}

/** Re-renders the tabs after a session's fields changed. */
function touch(root: string) {
  storeFor(root).set((st) => ({ ...st, sessions: [...st.sessions] }));
}

let nextId = 1;
const pageId = Math.random().toString(36).slice(2, 8);

/** Opens a new terminal tab; it starts once the tool window shows it. */
export function newSession(root: string, path = ""): Session {
  const id = `${pageId}-${nextId++}`;
  const term = new Terminal({
    fontFamily: cssVar("--mono") || "Menlo, monospace",
    fontSize: 13,
    lineHeight: 1.15,
    cursorBlink: true,
    scrollback: 10000,
    macOptionIsMeta: false, // ⌥ types characters, as in Terminal.app
    theme: terminalTheme(),
    allowProposedApi: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const host = document.createElement("div");
  host.className = "terminal-host";

  // Keystrokes go one call at a time, so fast typing can't arrive out of order.
  let pending = "";
  let sending = false;
  const send = (data: string) => {
    pending += data;
    if (sending) return;
    sending = true;
    (async () => {
      while (pending) {
        const chunk = pending;
        pending = "";
        await TerminalService.Write(id, chunk).catch(() => {});
      }
      sending = false;
    })();
  };

  const s: Session = { id, root, path, title: titleFor(root, path), term, fit, host, opened: false, started: false, failed: false, startedAt: 0, send };
  term.onData((d) => s.started && !s.failed && send(d));
  term.onResize(({ cols, rows }) => s.started && TerminalService.Resize(id, cols, rows).catch(() => {}));
  term.attachCustomKeyEventHandler((e) => terminalKey(s, e));

  byId.set(id, s);
  storeFor(root).set((st) => ({ sessions: [...st.sessions, s], active: id }));
  return s;
}

export function selectSession(root: string, id: string) {
  storeFor(root).set((st) => ({ ...st, active: id }));
}

/** Closes a tab, hanging up its shell. Closing the last one hides the tool window. */
export function closeSession(root: string, id: string) {
  const s = byId.get(id);
  if (s?.started && !s.failed) TerminalService.Close(id).catch(() => {});
  removeSession(root, id);
}

function removeSession(root: string, id: string) {
  const s = byId.get(id);
  if (!s) return;
  byId.delete(id);
  const st = storeFor(root).get();
  const i = st.sessions.findIndex((x) => x.id === id);
  const sessions = st.sessions.filter((x) => x.id !== id);
  const active = st.active !== id ? st.active : (sessions[Math.min(i, sessions.length - 1)]?.id ?? null);
  storeFor(root).set({ sessions, active });
  s.term.dispose();
  s.host.remove();
  if (sessions.length === 0) runAction("toolwindow.hide", root, TOOL_ID);
}

/**
 * Puts the session's terminal into container (only one shows at a time),
 * fits it to the container's size and, the first time, starts its shell.
 * Does nothing while the container has no size (a hidden project tab).
 */
export function attachSession(s: Session, container: HTMLElement) {
  if (container.clientWidth === 0 || container.clientHeight === 0) return;
  if (s.host.parentElement !== container) container.replaceChildren(s.host);
  if (!s.opened) {
    s.term.open(s.host);
    s.opened = true;
  }
  try {
    s.fit.fit();
  } catch {
    // not measurable yet; the next resize fits it
  }
  if (!s.started) start(s);
}

/** Sessions a reloaded page left behind would run unseen: end them before the first start. */
let cleanup: Promise<unknown> | null = null;

async function start(s: Session) {
  s.started = true;
  s.startedAt = Date.now();
  await (cleanup ??= TerminalService.CloseAll().catch(() => {}));
  try {
    const dir = await TerminalService.Start(s.id, s.root, s.path, s.term.cols, s.term.rows);
    if (s.path) {
      s.title = uniqueTitle(s.root, dir.slice(dir.lastIndexOf("/") + 1) || "Local", s.id);
      touch(s.root);
    }
    // The size may have changed while the shell started.
    TerminalService.Resize(s.id, s.term.cols, s.term.rows).catch(() => {});
  } catch (err) {
    s.failed = true;
    s.term.write(`\x1b[31mCould not start the shell: ${errorMessage(err)}\x1b[0m\r\n`);
    touch(s.root);
  }
}

export function updateThemes(root: string) {
  const theme = terminalTheme();
  for (const s of storeFor(root).get().sessions) s.term.options.theme = theme;
}

// ---- backend events ---------------------------------------------------------

Events.On(TerminalOutput, (ev) => {
  const s = byId.get(ev.data?.id);
  if (!s) return;
  const bytes = decodeBase64(ev.data.data);
  s.term.write(bytes, () => TerminalService.Ack(s.id, bytes.length).catch(() => {}));
});

Events.On(TerminalExit, (ev) => {
  const s = byId.get(ev.data?.id);
  if (!s) return;
  // A shell that dies at once (a broken profile, say) keeps its tab so the error stays readable.
  if (ev.data.code !== 0 && Date.now() - s.startedAt < 2000) {
    s.failed = true;
    s.term.write(`\r\n\x1b[2m[The shell exited with code ${ev.data.code}]\x1b[0m\r\n`);
    touch(s.root);
    return;
  }
  removeSession(s.root, s.id);
});

registerAction("terminal.open", (root: string, path = "") => {
  newSession(root, path);
  runAction("toolwindow.show", root, TOOL_ID);
});

registerAction("terminal.show", (root: string) => {
  if (storeFor(root).get().sessions.length === 0) newSession(root, "");
  runAction("toolwindow.show", root, TOOL_ID);
  // Already showing: just move the focus there. (A newly shown window focuses on attach.)
  const active = storeFor(root).get().active;
  if (active) byId.get(active)?.term.focus();
});

// ---- helpers ----------------------------------------------------------------

/** Keys the terminal leaves to the app or handles itself; false = not for the shell. */
function terminalKey(s: Session, e: KeyboardEvent): boolean {
  if (e.type !== "keydown") return true;
  // The tool window's own shortcut toggles it from here too.
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === "F12") return false;
  // Ctrl+C and Ctrl+V go to the shell elsewhere; copy and paste are Ctrl+Shift+C/V there.
  // (On macOS, ⌘C and ⌘V come through the Edit menu.)
  if (!isMac && e.ctrlKey && e.shiftKey && !e.altKey) {
    if (e.code === "KeyC") {
      e.preventDefault();
      if (s.term.hasSelection()) copySelection(s);
      return false;
    }
    if (e.code === "KeyV") {
      e.preventDefault();
      pasteInto(s);
      return false;
    }
  }
  return true;
}

export function copySelection(s: Session) {
  Clipboard.SetText(s.term.getSelection()).catch(() => {});
}

export function pasteInto(s: Session) {
  Clipboard.Text()
    .then((t) => t && s.term.paste(t))
    .catch(() => {});
}

function titleFor(root: string, path: string): string {
  const name = path ? path.slice(path.lastIndexOf("/") + 1) : "Local";
  return uniqueTitle(root, name, "");
}

/** "Local", then "Local (2)", "Local (3)"… among the project's tabs. */
function uniqueTitle(root: string, name: string, self: string): string {
  const taken = new Set(storeFor(root).get().sessions.filter((s) => s.id !== self).map((s) => s.title));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name} (${n})`)) return `${name} (${n})`;
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The app's colours with an ANSI palette for light or dark. */
function terminalTheme(): ITheme {
  const dark = currentTheme() === "dark";
  const base: ITheme = {
    background: cssVar("--panel"),
    foreground: cssVar("--text"),
    cursor: cssVar("--text"),
    cursorAccent: cssVar("--panel"),
    selectionBackground: cssVar("--selected"),
  };
  return dark
    ? {
        ...base,
        black: "#1e1f22", red: "#f0524f", green: "#5c962c", yellow: "#a68a0d",
        blue: "#3993d4", magenta: "#a771bf", cyan: "#00a3a3", white: "#808080",
        brightBlack: "#595959", brightRed: "#ff4050", brightGreen: "#4fc414", brightYellow: "#e5bf00",
        brightBlue: "#1fb0ff", brightMagenta: "#ed7eed", brightCyan: "#00e5e5", brightWhite: "#ffffff",
      }
    : {
        ...base,
        black: "#000000", red: "#cd3131", green: "#00bc00", yellow: "#949800",
        blue: "#0451a5", magenta: "#bc05bc", cyan: "#0598bc", white: "#555555",
        brightBlack: "#666666", brightRed: "#cd3131", brightGreen: "#14ce14", brightYellow: "#b5ba00",
        brightBlue: "#0451a5", brightMagenta: "#bc05bc", brightCyan: "#0598bc", brightWhite: "#a5a5a5",
      };
}
