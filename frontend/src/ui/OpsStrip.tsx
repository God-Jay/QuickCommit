import { useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";
import { OpService } from "../../bindings/quickcommit";
import { OpDone, OpProgress, OpStart } from "../../bindings/events";

interface Op {
  id: number;
  title: string;
  line: string;
}

/** Running operations (fetch, push, …) for one project, with Cancel. Shows nothing when idle. */
export function OpsStrip({ root }: { root: string }) {
  const [ops, setOps] = useState<Op[]>([]);
  useEffect(() => {
    const mine = (r?: string) => r === root;
    const offs = [
      Events.On(OpStart, (ev) => mine(ev.data?.root) && setOps((l) => [...l, { id: ev.data.id, title: ev.data.title, line: "" }])),
      Events.On(OpProgress, (ev) => mine(ev.data?.root) && setOps((l) => l.map((o) => (o.id === ev.data.id ? { ...o, line: ev.data.line ?? "" } : o)))),
      Events.On(OpDone, (ev) => mine(ev.data?.root) && setOps((l) => l.filter((o) => o.id !== ev.data.id))),
    ];
    return () => offs.forEach((off) => off());
  }, [root]);
  if (ops.length === 0) return null;
  return (
    <div className="ops-strip" role="status">
      {ops.map((o) => (
        <div key={o.id} className="op">
          <span className="spinner" aria-hidden="true" />
          <strong>{o.title}</strong>
          <span className="op-line">{o.line}</span>
          <button className="link" onClick={() => OpService.Cancel(o.id)}>
            Cancel
          </button>
        </div>
      ))}
    </div>
  );
}
