import { useState } from "react";
import { Dialog, openDialog } from "./Dialog";

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Items the action affects (files, commits, branches), listed under the message. */
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for things that lose work. */
  danger?: boolean;
}

/** Asks a yes/no question. Resolves true only if the user confirms. */
export async function confirm(o: ConfirmOptions): Promise<boolean> {
  const ok = await openDialog<boolean>((close) => (
    <Dialog
      title={o.title}
      onClose={() => close(false)}
      footer={
        <>
          <button onClick={() => close(false)}>{o.cancelLabel ?? "Cancel"}</button>
          <button className={`primary ${o.danger ? "danger" : ""}`} onClick={() => close(true)} data-autofocus>
            {o.confirmLabel ?? "OK"}
          </button>
        </>
      }
    >
      <p className="dialog-message">{o.message}</p>
      {o.details && o.details.length > 0 && (
        <ul className="dialog-details">
          {o.details.slice(0, 50).map((d) => (
            <li key={d}>{d}</li>
          ))}
          {o.details.length > 50 && <li className="muted">…and {o.details.length - 50} more</li>}
        </ul>
      )}
    </Dialog>
  ));
  return ok === true;
}

export interface PromptOptions {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** Return an error message to block confirming. */
  validate?: (value: string) => string | null;
  multiline?: boolean;
}

/** Asks for one line (or a block) of text. Resolves null when cancelled. */
export async function prompt(o: PromptOptions): Promise<string | null> {
  const v = await openDialog<string>((close) => <PromptDialog o={o} close={close} />);
  return v ?? null;
}

function PromptDialog({ o, close }: { o: PromptOptions; close: (v?: string) => void }) {
  const [value, setValue] = useState(o.initial ?? "");
  const error = o.validate?.(value) ?? null;
  const submit = () => !error && close(value);
  return (
    <Dialog
      title={o.title}
      onClose={() => close(undefined)}
      footer={
        <>
          <button onClick={() => close(undefined)}>Cancel</button>
          <button className="primary" disabled={!!error} onClick={submit}>
            {o.confirmLabel ?? "OK"}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{o.label}</span>
        {o.multiline ? (
          <textarea className="input" rows={6} value={value} placeholder={o.placeholder} onChange={(e) => setValue(e.target.value)} />
        ) : (
          <input
            className="input"
            value={value}
            placeholder={o.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
          />
        )}
      </label>
      {error && value !== (o.initial ?? "") && <p className="error-text small">{error}</p>}
    </Dialog>
  );
}
