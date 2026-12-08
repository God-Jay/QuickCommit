import { useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { OpService, RemoteService } from "../../../bindings/quickcommit";
import { OpDone, OpProgress, OpStart } from "../../../bindings/events";
import { hasAction, runAction } from "../../actions";
import { shortPath } from "../../format";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify } from "../../ui/toast";
import { errorMessage } from "../../util";
import "./remote.css";

/** Clone dialog: URL, parent folder, folder name; progress and cancel while cloning. */
export async function openCloneDialog() {
  const parent = await RemoteService.CloneDefaults().catch(() => "");
  const root = await openDialog<string>((close) => <CloneDialog initialParent={parent} close={close} />);
  if (!root) return;
  notify({ kind: "success", title: "Cloned", message: shortPath(root) });
  if (hasAction("project.open")) runAction("project.open", root);
}

/** The "Clone…" button on the home screen. */
export function CloneButton() {
  return (
    <button onClick={() => openCloneDialog()} title="Clone a repository and add it as a project">
      Clone…
    </button>
  );
}

function CloneDialog({ initialParent, close }: { initialParent: string; close: (root?: string) => void }) {
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState(initialParent);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState("");
  const [error, setError] = useState<string | null>(null);
  const opId = useRef<number | null>(null);
  const title = useRef("");

  // Suggest the folder name from the URL until the user types one.
  useEffect(() => {
    if (nameEdited) return;
    let stale = false;
    const t = setTimeout(() => {
      if (!url.trim()) return setName("");
      RemoteService.CloneName(url.trim()).then((n) => !stale && setName(n));
    }, 150);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [url, nameEdited]);

  // Progress of our clone (it runs with root "").
  useEffect(() => {
    const offs = [
      Events.On(OpStart, (ev) => {
        if (ev.data?.root === "" && title.current && ev.data.title === title.current) opId.current = ev.data.id;
      }),
      Events.On(OpProgress, (ev) => ev.data?.id === opId.current && setLine(ev.data.line ?? "")),
      Events.On(OpDone, (ev) => {
        if (ev.data?.id === opId.current) {
          opId.current = null;
          title.current = "";
        }
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  const browse = async () => {
    const dir = await RemoteService.ChooseFolder("Choose the folder to clone into").catch(() => "");
    if (dir) setParent(dir);
  };

  const ok = url.trim() && parent.trim() && name.trim() && !busy;
  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    setError(null);
    setLine("");
    title.current = "Cloning " + url.trim();
    try {
      const root = await RemoteService.Clone(url.trim(), parent.trim(), name.trim());
      close(root);
    } catch (err) {
      setBusy(false);
      const msg = errorMessage(err);
      setError(/cancel/i.test(msg) ? "Cancelled." : msg);
    }
  };

  const cancel = () => {
    if (busy && opId.current !== null) OpService.Cancel(opId.current);
    else if (!busy) close();
  };

  return (
    <Dialog
      title="Clone Repository"
      onClose={cancel}
      width={560}
      footer={
        <>
          <button onClick={cancel}>Cancel</button>
          <button className="primary" disabled={!ok} onClick={submit}>
            Clone
          </button>
        </>
      }
    >
      <label className="field">
        <span>URL</span>
        <input
          className="input"
          value={url}
          autoFocus
          disabled={busy}
          spellCheck={false}
          placeholder="https://host/user/repo.git or git@host:user/repo.git"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
        />
      </label>
      <label className="field">
        <span>Parent folder</span>
        <div className="field-row">
          <input className="input rm-grow" value={parent} disabled={busy} spellCheck={false} onChange={(e) => setParent(e.target.value)} />
          <button disabled={busy} onClick={browse}>
            Browse…
          </button>
        </div>
      </label>
      <label className="field">
        <span>Folder name</span>
        <input
          className="input"
          value={name}
          disabled={busy}
          spellCheck={false}
          onChange={(e) => {
            setName(e.target.value);
            setNameEdited(true);
          }}
        />
      </label>
      {parent && name && <p className="muted small">Clones into {shortPath(parent.replace(/\/$/, "") + "/" + name)}</p>}
      {busy && (
        <div className="rm-progress">
          <span className="spinner" aria-hidden="true" />
          <span className="op-line">{line || "Cloning…"}</span>
        </div>
      )}
      {error && <pre className="rm-output error-text">{error}</pre>}
    </Dialog>
  );
}
