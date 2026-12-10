import { useState } from "react";
import { Events, Window } from "@wailsio/runtime";
import { RemoteService, WindowService, type AuthPrompt } from "../../../bindings/quickcommit";
import { AskpassDone, AskpassPrompt } from "../../../bindings/events";
import { Dialog, openDialog } from "../../ui/Dialog";
import { baseName } from "../../format";
import "./remote.css";

/**
 * Credential prompts from git and ssh (through `quickcommit askpass`). The
 * window that started the operation shows the dialog; the answer goes
 * straight back to the backend and is never stored or logged here.
 */
let myWindow: string | null = null;
Window.Name()
  .then((n) => (myWindow = n))
  .catch(() => (myWindow = ""));

const open = new Map<number, () => void>();

/** The menu bar's details window, which can't take keyboard input. */
const TRAY_DETAILS_WINDOW = "tray-details";

function shouldShow(p: AuthPrompt): boolean {
  const view = document.documentElement.dataset.view ?? "main";
  if (view === "tray" || view === "tray-details") return false;
  // The main window asks for the menu bar's details (a fetch from there).
  if (p.window === TRAY_DETAILS_WINDOW) return view === "main";
  if (p.window) return myWindow === null ? view === "main" : p.window === myWindow;
  return view === "main";
}

Events.On(AskpassPrompt, (ev) => {
  const p = ev.data as AuthPrompt | undefined;
  if (!p || open.has(p.id) || !shouldShow(p)) return;
  if (p.window === TRAY_DETAILS_WINDOW) WindowService.ShowProject(p.root).catch(() => {});
  let answered = false;
  const answer = (value: string | undefined) => {
    if (answered) return;
    answered = true;
    RemoteService.AnswerPrompt(p.id, value ?? "", value !== undefined).catch(() => {});
  };
  openDialog<string>((close) => {
    open.set(p.id, () => {
      answered = true; // closed elsewhere (answered in another window, or timed out)
      close(undefined);
    });
    return (
      <AuthDialog
        prompt={p}
        onDone={(v) => {
          answer(v);
          close(v);
        }}
      />
    );
  }).finally(() => open.delete(p.id));
});

Events.On(AskpassDone, (ev) => {
  const id = ev.data?.id;
  if (id !== undefined) open.get(id)?.();
});

function AuthDialog({ prompt: p, onDone }: { prompt: AuthPrompt; onDone: (value?: string) => void }) {
  const [value, setValue] = useState("");
  const submit = () => onDone(value);
  // ssh host key questions want "yes"/"no".
  const yesNo = /\(yes\/no/i.test(p.prompt);
  return (
    <Dialog
      title={p.secret ? "Authentication Required" : "Git Asks"}
      onClose={() => onDone(undefined)}
      width={460}
      footer={
        <>
          <button onClick={() => onDone(undefined)}>Cancel</button>
          {yesNo ? (
            <>
              <button onClick={() => onDone("no")}>No</button>
              <button className="primary" onClick={() => onDone("yes")}>
                Yes
              </button>
            </>
          ) : (
            <button className="primary" onClick={submit}>
              OK
            </button>
          )}
        </>
      }
    >
      {p.root && <p className="muted small rm-auth-project">{baseName(p.root)}</p>}
      <p className="dialog-message rm-auth-prompt">{p.prompt}</p>
      {!yesNo && (
        <input
          className="input"
          type={p.secret ? "password" : "text"}
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
        />
      )}
      {p.secret && <p className="muted small">The answer is passed to git once and not saved by QuickCommit. Your credential helper may store it.</p>}
    </Dialog>
  );
}
