import { useState } from "react";
import type { RebaseEntry, RebasePlan } from "../../../bindings/quickcommit/internal/git/models";
import { formatDate } from "../../format";
import { Dialog, openDialog } from "../../ui/Dialog";
import { firstLine, shortHash } from "./model";

const ACTIONS: { id: string; label: string; key: string; help: string }[] = [
  { id: "pick", label: "Pick", key: "p", help: "use the commit" },
  { id: "reword", label: "Reword", key: "r", help: "use the commit, edit its message" },
  { id: "edit", label: "Edit", key: "e", help: "use the commit, stop to amend it" },
  { id: "squash", label: "Squash", key: "s", help: "meld into the previous commit, edit the combined message" },
  { id: "fixup", label: "Fixup", key: "f", help: "meld into the previous commit, keep its message" },
  { id: "drop", label: "Drop", key: "d", help: "remove the commit" },
];

interface Item extends RebaseEntry {
  original: string; // the commit's own message
}

/** The interactive rebase editor. Resolves with the entries to run, oldest first, or undefined. */
export function openRebaseDialog(plan: RebasePlan): Promise<RebaseEntry[] | undefined> {
  return openDialog<RebaseEntry[]>((close) => <RebaseDialog plan={plan} close={close} />);
}

function fresh(plan: RebasePlan): Item[] {
  return (plan.entries ?? []).map((e) => ({ ...e, action: "pick", original: e.message }));
}

/** The message the commit before i ends up with (what a squash at i melds into). */
function messageBefore(items: Item[], i: number): string {
  for (let j = i - 1; j >= 0; j--) {
    const e = items[j];
    if (e.action === "drop" || e.action === "fixup") continue;
    if (e.action === "squash" || e.action === "reword") return e.message;
    return e.original;
  }
  return "";
}

function problems(items: Item[]): string | null {
  const first = items.find((e) => e.action !== "drop");
  if (!first) return "Every commit is dropped: use Reset Current Branch instead.";
  if (first.action === "squash" || first.action === "fixup") return `${shortHash(first.hash)} has no earlier commit to ${first.action} into.`;
  const empty = items.find((e) => (e.action === "reword" || e.action === "squash") && !e.message.trim());
  if (empty) return `The message for ${shortHash(empty.hash)} is empty.`;
  return null;
}

function RebaseDialog({ plan, close }: { plan: RebasePlan; close: (v?: RebaseEntry[]) => void }) {
  const [items, setItems] = useState<Item[]>(() => fresh(plan));
  const [sel, setSel] = useState(items.length - 1);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const cur = items[sel];
  const error = problems(items);
  const changed = items.some((e, i) => e.action !== "pick" || e.hash !== plan.entries![i].hash || e.message !== e.original);

  const setAction = (i: number, action: string) =>
    setItems((list) => {
      const next = [...list];
      const e = { ...next[i], action };
      if (action === "squash" && (e.message === e.original || !e.message.trim())) {
        const before = messageBefore(next, i);
        e.message = before ? `${before}\n\n${e.original}` : e.original;
      } else if (action !== "reword" && action !== "squash") {
        e.message = e.original;
      }
      next[i] = e;
      return next;
    });

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= items.length) return;
    setItems((list) => {
      const next = [...list];
      const [e] = next.splice(from, 1);
      next.splice(to, 0, e);
      return next;
    });
    setSel(to);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("textarea, select, input")) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const d = e.key === "ArrowUp" ? -1 : 1;
      if (e.altKey || e.metaKey) move(sel, sel + d);
      else setSel(Math.max(0, Math.min(items.length - 1, sel + d)));
      return;
    }
    const a = ACTIONS.find((x) => x.key === e.key.toLowerCase());
    if (a && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      setAction(sel, a.id);
    }
  };

  const editable = cur && (cur.action === "reword" || cur.action === "squash");

  return (
    <Dialog
      title={`Interactive Rebase${plan.branch ? ` — ${plan.branch}` : ""}`}
      onClose={() => close()}
      large
      footer={
        <>
          {error && <span className="error-text small lg-rebase-error">{error}</span>}
          <span className="spacer" />
          <button disabled={!changed} onClick={() => setItems(fresh(plan))}>
            Reset
          </button>
          <button onClick={() => close()}>Cancel</button>
          <button
            className="primary"
            disabled={!!error || !changed}
            onClick={() => close(items.map(({ original: _o, ...e }) => ({ ...e, message: e.action === "reword" || e.action === "squash" ? e.message : "" })))}
          >
            Start Rebasing
          </button>
        </>
      }
    >
      <div className="lg-rebase" onKeyDown={onKeyDown}>
        <div className="lg-rebase-help muted">
          Oldest commit at the top. Drag rows (or ⌥↑ / ⌥↓) to reorder; keys P R E S F D set the action.
        </div>
        <div className="lg-rebase-list" tabIndex={0} data-autofocus role="listbox">
          {items.map((e, i) => (
            <div
              key={e.hash}
              role="option"
              aria-selected={i === sel}
              className={`lg-rebase-row ${i === sel ? "selected" : ""} act-${e.action} ${over === i && drag !== null && drag !== i ? (drag < i ? "drop-after" : "drop-before") : ""}`}
              draggable
              onDragStart={(ev) => {
                setDrag(i);
                ev.dataTransfer.effectAllowed = "move";
                ev.dataTransfer.setData("text/plain", e.hash);
              }}
              onDragOver={(ev) => {
                ev.preventDefault();
                setOver(i);
              }}
              onDragEnd={() => {
                setDrag(null);
                setOver(null);
              }}
              onDrop={(ev) => {
                ev.preventDefault();
                if (drag !== null) move(drag, i);
                setDrag(null);
                setOver(null);
              }}
              onMouseDown={() => setSel(i)}
            >
              <span className="lg-drag" title="Drag to reorder">
                ⋮⋮
              </span>
              <select className="input lg-rebase-action" value={e.action} onChange={(ev) => setAction(i, ev.target.value)} onMouseDown={(ev) => ev.stopPropagation()} onClick={() => setSel(i)}>
                {ACTIONS.map((a) => (
                  <option key={a.id} value={a.id} title={a.help}>
                    {a.label}
                  </option>
                ))}
              </select>
              <span className="lg-hash-text">{shortHash(e.hash)}</span>
              <span className="lg-rebase-subject" title={e.message}>
                {firstLine(e.action === "reword" || e.action === "squash" ? e.message : e.original)}
              </span>
              <span className="muted lg-rebase-author">{e.author}</span>
              <span className="muted lg-rebase-date">{formatDate(e.time)}</span>
            </div>
          ))}
        </div>
        <div className="lg-rebase-message">
          {cur && (
            <>
              <div className="lg-section-title">
                {editable ? (cur.action === "squash" ? "Message of the combined commit" : "New message") : "Message"} — {shortHash(cur.hash)}
                <span className="muted"> · {ACTIONS.find((a) => a.id === cur.action)?.help}</span>
              </div>
              <textarea
                className="input lg-rebase-text"
                value={editable ? cur.message : cur.original}
                readOnly={!editable}
                onChange={(ev) => {
                  const v = ev.target.value;
                  setItems((list) => list.map((x, j) => (j === sel ? { ...x, message: v } : x)));
                }}
              />
              {!editable && <div className="muted small">Choose Reword or Squash to change the message.</div>}
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
