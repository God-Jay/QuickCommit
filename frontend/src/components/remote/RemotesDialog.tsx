import { useCallback, useEffect, useState } from "react";
import { RemoteService } from "../../../bindings/quickcommit";
import type { Remote } from "../../../bindings/quickcommit/internal/git/models";
import { confirm, prompt } from "../../ui/confirm";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage } from "../../util";
import "./remote.css";

export function openRemotesDialog(root: string) {
  return openDialog<void>((close) => <RemotesDialog root={root} close={close} />);
}

function RemotesDialog({ root, close }: { root: string; close: () => void }) {
  const [remotes, setRemotes] = useState<Remote[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    RemoteService.Remotes(root)
      .then((list) => {
        setRemotes(list ?? []);
        setSel((s) => (s && list?.some((r) => r.name === s) ? s : (list?.[0]?.name ?? null)));
      })
      .catch((err) => setError(errorMessage(err)));
  }, [root]);
  useEffect(reload, [reload]);

  const act = async (title: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      reload();
    } catch (err) {
      notifyError(title, err);
    }
  };
  const current = remotes?.find((r) => r.name === sel);

  const add = async () => {
    const v = await openDialog<{ name: string; url: string }>((done) => <AddRemoteDialog first={!remotes?.length} close={done} />);
    if (!v) return;
    await act("Could not add the remote", async () => {
      await RemoteService.AddRemote(root, v.name, v.url);
      setSel(v.name);
      const fetchNow = await confirm({ title: "Remote Added", message: `Fetch '${v.name}' now?`, confirmLabel: "Fetch", cancelLabel: "Later" });
      if (fetchNow) RemoteService.Fetch(root, v.name).then(() => notify({ kind: "success", title: `Fetched ${v.name}` }), (err) => notifyError(`Fetch of ${v.name} failed`, err));
    });
  };

  const editURL = async (r: Remote, push: boolean) => {
    const url = await prompt({ title: push ? "Set Push URL" : "Set URL", label: `${push ? "Push URL" : "URL"} of '${r.name}'`, initial: push ? r.pushUrl : r.fetchUrl, confirmLabel: "Save", validate: (v) => (v.trim() ? null : "Enter a URL") });
    if (url === null || url.trim() === (push ? r.pushUrl : r.fetchUrl)) return;
    await act("Could not change the URL", () => RemoteService.SetRemoteURL(root, r.name, url.trim(), push));
  };

  const rename = async (r: Remote) => {
    const to = await prompt({ title: "Rename Remote", label: `New name for '${r.name}'`, initial: r.name, confirmLabel: "Rename", validate: (v) => (!v.trim() ? "Enter a name" : /\s/.test(v) ? "Names can't contain spaces" : null) });
    if (!to || to.trim() === r.name) return;
    await act("Could not rename the remote", async () => {
      await RemoteService.RenameRemote(root, r.name, to.trim());
      setSel(to.trim());
    });
  };

  const remove = async (r: Remote) => {
    const ok = await confirm({
      title: "Remove Remote",
      message: `Remove remote '${r.name}'? Its remote-tracking branches (${r.name}/…) and the upstream settings that use it are removed from this repository. Nothing on the server changes.`,
      details: [r.fetchUrl],
      confirmLabel: "Remove",
      danger: true,
    });
    if (ok) await act("Could not remove the remote", () => RemoteService.RemoveRemote(root, r.name));
  };

  return (
    <Dialog
      title="Git Remotes"
      onClose={close}
      width={640}
      footer={
        <>
          <button onClick={add}>Add…</button>
          <span className="spacer" />
          <button className="primary" onClick={close}>
            Close
          </button>
        </>
      }
    >
      {error && <p className="error-text small">{error}</p>}
      <div className="rm-remotes" tabIndex={0} data-autofocus>
        {remotes?.length === 0 && <div className="bp-empty">No remotes. Add one to fetch and push.</div>}
        {remotes?.map((r) => (
          <div key={r.name} className={`rm-remote ${sel === r.name ? "selected" : ""}`} onClick={() => setSel(r.name)} onDoubleClick={() => editURL(r, false)}>
            <strong>{r.name}</strong>
            <span className="rm-url" title={r.fetchUrl}>
              {r.fetchUrl}
            </span>
            {r.pushUrl && r.pushUrl !== r.fetchUrl && (
              <span className="rm-url muted" title={`Push: ${r.pushUrl}`}>
                push: {r.pushUrl}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="field-row">
        <button disabled={!current} onClick={() => current && editURL(current, false)}>
          Edit URL…
        </button>
        <button disabled={!current} onClick={() => current && editURL(current, true)}>
          Push URL…
        </button>
        <button disabled={!current} onClick={() => current && rename(current)}>
          Rename…
        </button>
        <span className="spacer" />
        <button className="danger" disabled={!current} onClick={() => current && remove(current)}>
          Remove
        </button>
      </div>
    </Dialog>
  );
}

function AddRemoteDialog({ first, close }: { first: boolean; close: (v?: { name: string; url: string }) => void }) {
  const [name, setName] = useState(first ? "origin" : "");
  const [url, setUrl] = useState("");
  const ok = name.trim() && !/\s/.test(name.trim()) && url.trim();
  const submit = () => ok && close({ name: name.trim(), url: url.trim() });
  return (
    <Dialog
      title="Add Remote"
      onClose={() => close()}
      width={480}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button className="primary" disabled={!ok} onClick={submit}>
            Add
          </button>
        </>
      }
    >
      <label className="field">
        <span>URL</span>
        <input className="input" value={url} autoFocus spellCheck={false} placeholder="https://… or git@host:path.git" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      </label>
      <label className="field">
        <span>Name</span>
        <input className="input" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      </label>
    </Dialog>
  );
}
