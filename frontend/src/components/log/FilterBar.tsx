import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BranchRef, LogFilter } from "../../../bindings/quickcommit/internal/git/models";
import { emptyFilter, isDefaultFilter, shortRef } from "./model";
import { OverflowButton, PopoverButton } from "./Popover";

interface Props {
  filter: LogFilter;
  onChange: (f: LogFilter) => void;
  branches: BranchRef[];
  userEmail: string;
}

/** Text search and the Branch / User / Date / Paths filters of a Log tab. */
export function FilterBar({ filter, onChange, branches, userEmail }: Props) {
  const set = (patch: Partial<LogFilter>) => onChange({ ...filter, ...patch });

  // The text box applies after a short pause in typing.
  const [text, setText] = useState(filter.text);
  useEffect(() => setText(filter.text), [filter.text]);
  const timer = useRef<number>();
  const onText = (v: string) => {
    setText(v);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => set({ text: v }), 350);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const branchLabel = filter.branches?.length ? filter.branches.map(shortRef).join(", ") : "All";
  const dateLabel = filter.since || filter.until ? dateRangeLabel(filter.since, filter.until) : "All";
  const pathLabel = filter.paths?.length ? filter.paths.join(", ") : "All";

  const items: { key: string; node: ReactNode }[] = [
    {
      key: "branch",
      node: (
        <PopoverButton label={<span className="lg-filter-label">Branch: {branchLabel}</span>} active={!!filter.branches?.length} onClear={() => set({ branches: [] })} title="Filter by branch">
          {(close) => <BranchChooser value={filter.branches ?? []} branches={branches} onChange={(b) => set({ branches: b })} close={close} />}
        </PopoverButton>
      ),
    },
    {
      key: "user",
      node: (
        <PopoverButton label={<span className="lg-filter-label">User: {filter.author || "All"}</span>} active={!!filter.author} onClear={() => set({ author: "" })} title="Filter by author">
          {(close) => <UserChooser value={filter.author} userEmail={userEmail} onChange={(a) => set({ author: a })} close={close} />}
        </PopoverButton>
      ),
    },
    {
      key: "date",
      node: (
        <PopoverButton label={<span className="lg-filter-label">Date: {dateLabel}</span>} active={!!(filter.since || filter.until)} onClear={() => set({ since: 0, until: 0 })} title="Filter by date">
          {(close) => <DateChooser since={filter.since} until={filter.until} onChange={(since, until) => set({ since, until })} close={close} />}
        </PopoverButton>
      ),
    },
    {
      key: "paths",
      node: (
        <PopoverButton label={<span className="lg-filter-label">Paths: {pathLabel}</span>} active={!!filter.paths?.length} onClear={() => set({ paths: [] })} title="Filter by paths">
          {(close) => <PathChooser value={filter.paths ?? []} onChange={(p) => set({ paths: p })} close={close} />}
        </PopoverButton>
      ),
    },
  ];
  if (!isDefaultFilter(filter)) {
    items.push({
      key: "reset",
      node: (
        <button className="link lg-reset" onClick={() => onChange({ ...emptyFilter(), regex: filter.regex, caseSensitive: filter.caseSensitive })}>
          Reset filters
        </button>
      ),
    });
  }
  const { row, search, fit, itemRef } = useOverflow(items.map((i) => i.key));
  const shown = items.slice(0, fit);
  const hidden = items.slice(fit);

  return (
    <div className={`lg-filters ${shown.length === 0 ? "squeezed" : ""}`} ref={row}>
      <div className="lg-search" ref={search}>
        <input
          className="input"
          placeholder="Text or hash"
          value={text}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              window.clearTimeout(timer.current);
              set({ text });
            } else if (e.key === "Escape" && text) {
              e.stopPropagation();
              onText("");
            }
          }}
          aria-label="Search commits"
        />
        <button
          className={`lg-opt ${filter.regex ? "on" : ""}`}
          title="Regular expression"
          aria-pressed={filter.regex}
          onClick={() => set({ regex: !filter.regex })}
        >
          .*
        </button>
        <button
          className={`lg-opt ${filter.caseSensitive ? "on" : ""}`}
          title="Match case"
          aria-pressed={filter.caseSensitive}
          onClick={() => set({ caseSensitive: !filter.caseSensitive })}
        >
          Cc
        </button>
      </div>

      {shown.map((i) => (
        <span key={i.key} className="lg-filter-item" ref={itemRef(i.key)}>
          {i.node}
        </span>
      ))}
      {hidden.length > 0 && (
        <OverflowButton title={`More filters (${hidden.length})`}>
          {hidden.map((i) => (
            <span key={i.key} className="lg-filter-item">
              {i.node}
            </span>
          ))}
        </OverflowButton>
      )}
    </div>
  );
}

const GAP = 4; // .lg-filters gap
const OVERFLOW_W = 24; // .lg-overflow-btn

/**
 * How many of a row's items fit after its search box; the rest go behind a ›.
 * Each item's width is measured while it is in the row and remembered for
 * when it isn't, so the row knows when it fits again.
 */
function useOverflow(keys: string[]) {
  const row = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const widths = useRef(new Map<string, number>());
  const [fit, setFit] = useState(keys.length);
  const keysRef = useRef(keys);
  keysRef.current = keys;

  const measure = useCallback(() => {
    const r = row.current;
    if (!r) return;
    for (const [k, el] of els.current) widths.current.set(k, el.offsetWidth);
    const ks = keysRef.current;
    const avail = r.clientWidth - (search.current?.offsetWidth ?? 0);
    // Items without a width yet (never shown) count as fitting, so they get shown and measured.
    const w = ks.map((k) => (widths.current.get(k) ?? 0) + GAP);
    let n = ks.length;
    if (w.reduce((a, b) => a + b, 0) > avail) {
      let used = OVERFLOW_W + GAP;
      n = 0;
      while (n < ks.length && used + w[n] <= avail) used += w[n++];
    }
    setFit((f) => (f === n ? f : n));
  }, []);

  // After every render (labels change widths) and whenever the row is resized.
  useLayoutEffect(measure);
  useEffect(() => {
    const r = row.current;
    if (!r) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(r);
    return () => ro.disconnect();
  }, [measure]);

  const itemRef = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      if (el) els.current.set(key, el);
      else els.current.delete(key);
    },
    [],
  );
  return { row, search, fit: Math.min(fit, keys.length), itemRef };
}

function BranchChooser({ value, branches, onChange, close }: { value: string[]; branches: BranchRef[]; onChange: (v: string[]) => void; close: () => void }) {
  const [q, setQ] = useState("");
  const items = useMemo(() => {
    const all = [{ ref: "HEAD", label: "HEAD (current branch)" }, ...branches.map((b) => ({ ref: (b.remote ? "refs/remotes/" : "refs/heads/") + b.name, label: b.name }))];
    const needle = q.toLowerCase();
    return all.filter((i) => !needle || i.label.toLowerCase().includes(needle));
  }, [branches, q]);
  const toggle = (ref: string, only: boolean) => {
    if (only) return onChange(value.length === 1 && value[0] === ref ? [] : [ref]);
    onChange(value.includes(ref) ? value.filter((v) => v !== ref) : [...value, ref]);
  };
  return (
    <div className="lg-chooser">
      <input className="input" placeholder="Search branches" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="lg-chooser-list">
        <div
          className={`lg-chooser-item ${value.length === 0 ? "checked" : ""}`}
          onClick={() => {
            onChange([]);
            close();
          }}
        >
          <span className="lg-check">{value.length === 0 ? "✓" : ""}</span>All branches
        </div>
        {items.map((i) => (
          <div
            key={i.ref}
            className={`lg-chooser-item ${value.includes(i.ref) ? "checked" : ""}`}
            title="Click to show only this branch; ⌘-click to add it"
            onClick={(e) => {
              const multi = e.metaKey || e.ctrlKey;
              toggle(i.ref, !multi);
              if (!multi) close();
            }}
          >
            <input type="checkbox" checked={value.includes(i.ref)} onChange={() => toggle(i.ref, false)} onClick={(e) => e.stopPropagation()} />
            {i.label}
          </div>
        ))}
      </div>
    </div>
  );
}

function UserChooser({ value, userEmail, onChange, close }: { value: string; userEmail: string; onChange: (v: string) => void; close: () => void }) {
  const [v, setV] = useState(value);
  const apply = (x: string) => {
    onChange(x);
    close();
  };
  return (
    <div className="lg-chooser">
      <div className="lg-chooser-item" onClick={() => apply("")}>
        <span className="lg-check">{value === "" ? "✓" : ""}</span>All users
      </div>
      {userEmail && (
        <div className="lg-chooser-item" onClick={() => apply(userEmail)}>
          <span className="lg-check">{value === userEmail ? "✓" : ""}</span>Me ({userEmail})
        </div>
      )}
      <label className="field">
        <span>Name or email</span>
        <input className="input" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && apply(v.trim())} autoFocus />
      </label>
      <div className="lg-chooser-actions">
        <button className="primary" onClick={() => apply(v.trim())}>
          Apply
        </button>
      </div>
    </div>
  );
}

const DAY = 86400;

function toInputDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fromInputDate(s: string, endOfDay: boolean): number {
  if (!s) return 0;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
  return Math.floor(t.getTime() / 1000);
}

function dateRangeLabel(since: number, until: number): string {
  const f = (t: number) => new Date(t * 1000).toLocaleDateString();
  if (since && until) return `${f(since)} – ${f(until)}`;
  if (since) return `since ${f(since)}`;
  return `until ${f(until)}`;
}

function DateChooser({ since, until, onChange, close }: { since: number; until: number; onChange: (s: number, u: number) => void; close: () => void }) {
  const [s, setS] = useState(toInputDate(since));
  const [u, setU] = useState(toInputDate(until));
  const now = Math.floor(Date.now() / 1000);
  const preset = (days: number) => {
    onChange(now - days * DAY, 0);
    close();
  };
  return (
    <div className="lg-chooser">
      <div className="lg-chooser-item" onClick={() => (onChange(0, 0), close())}>
        <span className="lg-check">{!since && !until ? "✓" : ""}</span>All time
      </div>
      <div className="lg-chooser-item" onClick={() => preset(1)}>
        <span className="lg-check" />
        Last 24 hours
      </div>
      <div className="lg-chooser-item" onClick={() => preset(7)}>
        <span className="lg-check" />
        Last 7 days
      </div>
      <div className="lg-chooser-item" onClick={() => preset(30)}>
        <span className="lg-check" />
        Last 30 days
      </div>
      <div className="field-row">
        <label className="field">
          <span>From</span>
          <input className="input" type="date" value={s} onChange={(e) => setS(e.target.value)} />
        </label>
        <label className="field">
          <span>To</span>
          <input className="input" type="date" value={u} onChange={(e) => setU(e.target.value)} />
        </label>
      </div>
      <div className="lg-chooser-actions">
        <button
          className="primary"
          onClick={() => {
            onChange(fromInputDate(s, false), fromInputDate(u, true));
            close();
          }}
        >
          Apply
        </button>
      </div>
    </div>
  );
}

function PathChooser({ value, onChange, close }: { value: string[]; onChange: (v: string[]) => void; close: () => void }) {
  const [v, setV] = useState(value.join("\n"));
  const apply = () => {
    onChange(
      v
        .split("\n")
        .map((p) => p.trim().replace(/^\.?\//, ""))
        .filter(Boolean),
    );
    close();
  };
  return (
    <div className="lg-chooser">
      <label className="field">
        <span>Files or folders, relative to the repository root, one per line</span>
        <textarea className="input lg-paths" rows={4} value={v} onChange={(e) => setV(e.target.value)} autoFocus />
      </label>
      <div className="lg-chooser-actions">
        <button
          onClick={() => {
            onChange([]);
            close();
          }}
        >
          Clear
        </button>
        <button className="primary" onClick={apply}>
          Apply
        </button>
      </div>
    </div>
  );
}
