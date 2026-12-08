import { useCallback, useEffect, useState } from "react";
import { ToolsService } from "../../../bindings/quickcommit";
import type { ApplyResult } from "../../../bindings/quickcommit/internal/git/models";
import { runAction } from "../../actions";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage } from "../../util";
import "./tools.css";

export interface PatchOpts {
  paths?: string[];
  commits?: string[];
}

/** Create Patch: local changes of paths (all when none) or the given commits, saved to a file or copied. */
export function openCreatePatch(root: string, opts: PatchOpts = {}) {
  return openDialog((close) => <CreatePatchDialog root={root} opts={opts} close={() => close()} />);
}

function CreatePatchDialog({ root, opts, close }: { root: string; opts: PatchOpts; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const o = { paths: opts.paths ?? [], commits: opts.commits ?? [] };

  useEffect(() => {
    ToolsService.CreatePatch(root, o)
      .then((p) => setPreview(p))
      .catch((err) => setError(errorMessage(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  const what =
    o.commits.length > 0
      ? `${o.commits.length} commit${o.commits.length === 1 ? "" : "s"}`
      : o.paths.length > 0
        ? `local changes of ${o.paths.length} file${o.paths.length === 1 ? "" : "s"}`
        : "all local changes";

  const save = async () => {
    setBusy(true);
    try {
      const path = await ToolsService.SavePatch(root, o);
      if (path) {
        notify({ kind: "success", title: "Patch saved", message: path });
        close();
      }
    } catch (err) {
      notifyError("Saving the patch failed", err);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    setBusy(true);
    try {
      await ToolsService.CopyPatch(root, o);
      notify({ kind: "success", title: "Patch copied to the clipboard" });
      close();
    } catch (err) {
      notifyError("Copying the patch failed", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Create Patch"
      onClose={close}
      width={720}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button disabled={busy || !preview} onClick={copy}>
            Copy to Clipboard
          </button>
          <button className="primary" disabled={busy || !preview} onClick={save}>
            Save to File…
          </button>
        </>
      }
    >
      <p className="dialog-message">Create a patch from {what}. It includes untracked and binary files, and can be applied with Apply Patch or git apply.</p>
      {error ? <p className="error-text">{error}</p> : <pre className="patch-preview">{preview === null ? "Loading…" : preview.length > 60000 ? preview.slice(0, 60000) + "\n…" : preview}</pre>}
    </Dialog>
  );
}

/** Apply Patch: choose a file (or use the clipboard), check it, apply it. */
export function openApplyPatch(root: string) {
  return openDialog((close) => <ApplyPatchDialog root={root} close={() => close()} />);
}

function ApplyPatchDialog({ root, close }: { root: string; close: () => void }) {
  const [path, setPath] = useState("");
  const [clipboard, setClipboard] = useState(false);
  const [threeWay, setThreeWay] = useState(true);
  const [check, setCheck] = useState<ApplyResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);

  const choose = useCallback(async () => {
    try {
      const p = await ToolsService.ChoosePatchFile(root);
      if (p) {
        setPath(p);
        setClipboard(false);
      }
    } catch (err) {
      notifyError("Choosing a file failed", err);
    }
  }, [root]);

  // Ask for the file right away, as the IDE does.
  useEffect(() => {
    choose();
  }, [choose]);

  const hasSource = clipboard || path !== "";
  useEffect(() => {
    setCheck(null);
    setCheckError(null);
    if (!hasSource) return;
    let stale = false;
    setChecking(true);
    ToolsService.CheckPatch(root, { path, clipboard, threeWay })
      .then((r) => !stale && setCheck(r))
      .catch((err) => !stale && setCheckError(errorMessage(err)))
      .finally(() => !stale && setChecking(false));
    return () => {
      stale = true;
    };
  }, [root, path, clipboard, threeWay, hasSource]);

  const apply = async () => {
    setBusy(true);
    try {
      const res = await ToolsService.ApplyPatch(root, { path, clipboard, threeWay });
      if (res?.conflicts) {
        notify({ kind: "info", title: "Patch applied with conflicts", message: "Resolve the conflicts to finish." });
        close();
        runAction("conflicts.open", root);
      } else if (res?.ok) {
        notify({ kind: "success", title: "Patch applied" });
        close();
      } else {
        setCheck(res);
      }
    } catch (err) {
      notifyError("Applying the patch failed", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Apply Patch"
      onClose={close}
      width={640}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={busy || checking || !check?.ok} onClick={apply}>
            Apply
          </button>
        </>
      }
    >
      <div className="field">
        <span>Patch</span>
        <div className="field-row">
          <label className="toggle">
            <input type="radio" checked={!clipboard} onChange={() => setClipboard(false)} /> File
          </label>
          <input className="input patch-path" readOnly value={path} placeholder="No file chosen" onClick={choose} />
          <button onClick={choose}>Choose…</button>
        </div>
        <label className="toggle">
          <input type="radio" checked={clipboard} onChange={() => setClipboard(true)} /> Text on the clipboard
        </label>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={threeWay} onChange={(e) => setThreeWay(e.target.checked)} /> Fall back to a three-way merge (--3way)
        <span className="muted small">leaves conflicts to resolve instead of failing</span>
      </label>
      <div className="field">
        <span>Check</span>
        {!hasSource ? (
          <p className="muted small patch-status">Choose a patch to check it.</p>
        ) : checking ? (
          <p className="muted small patch-status">Checking…</p>
        ) : checkError ? (
          <p className="error-text small patch-status">{checkError}</p>
        ) : check ? (
          <>
            <p className={`small patch-status ${check.ok ? "st-added" : "error-text"}`}>{check.ok ? "The patch applies." : "The patch does not apply."}</p>
            {check.output && <pre className="patch-preview">{check.output}</pre>}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
