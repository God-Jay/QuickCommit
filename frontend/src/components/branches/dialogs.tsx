import { useEffect, useRef, useState } from "react";
import { BranchService } from "../../../bindings/quickcommit";
import { loadBranches, type Branches } from "./common";
import { confirm } from "../../ui/confirm";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { checkout } from "./checkout";
import { reportIntegrate } from "./common";
import { ExistingTags } from "../../ui/ExistingTags";
import { TagNameHint } from "../../ui/TagNameHint";
import "./branches.css";

/** <datalist> of branch and tag names for revision inputs. */
function RefOptions({ id, list, tags = true }: { id: string; list: Branches | null; tags?: boolean }) {
  return (
    <datalist id={id}>
      {list?.local.map((b) => <option key={b.ref} value={b.name} />)}
      {list?.remote.map((b) => <option key={b.ref} value={b.name} />)}
      {tags && list?.tags.map((t) => <option key={"t:" + t.name} value={t.name} />)}
    </datalist>
  );
}

function useBranchList(root: string) {
  const [list, setList] = useState<Branches | null>(null);
  useEffect(() => {
    loadBranches(root)
      .then(setList)
      .catch(() => setList(null));
  }, [root]);
  return list;
}

// ---- Merge ----

export function openMergeDialog(root: string, branch?: string) {
  return openDialog<void>((close) => <MergeDialog root={root} initial={branch ?? ""} close={close} />);
}

function MergeDialog({ root, initial, close }: { root: string; initial: string; close: () => void }) {
  const list = useBranchList(root);
  const [branch, setBranch] = useState(initial);
  const [noFF, setNoFF] = useState(false);
  const [ffOnly, setFFOnly] = useState(false);
  const [squash, setSquash] = useState(false);
  const [noCommit, setNoCommit] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const canMessage = !ffOnly && !squash;

  const submit = async () => {
    if (!branch.trim() || busy) return;
    setBusy(true);
    try {
      const res = await BranchService.Merge(root, { branch: branch.trim(), noFF, ffOnly, squash, noCommit, message: canMessage ? message : "" });
      close();
      reportIntegrate(root, res, `Merge of ${branch.trim()}`);
    } catch (err) {
      setBusy(false);
      notifyError(`Merge of ${branch.trim()} failed`, err);
    }
  };

  return (
    <Dialog
      title={`Merge into ${list?.head || "HEAD"}`}
      onClose={close}
      width={480}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!branch.trim() || busy} onClick={submit}>
            Merge
          </button>
        </>
      }
    >
      <label className="field">
        <span>Branch to merge</span>
        <input className="input" list="bp-merge-refs" value={branch} autoFocus spellCheck={false} onChange={(e) => setBranch(e.target.value)} />
        <RefOptions id="bp-merge-refs" list={list} />
      </label>
      <div className="bp-options">
        <label className="field-row" title="Always create a merge commit">
          <input type="checkbox" checked={noFF} disabled={ffOnly || squash} onChange={(e) => setNoFF(e.target.checked)} />
          --no-ff
        </label>
        <label className="field-row" title="Only fast-forward; fail otherwise">
          <input type="checkbox" checked={ffOnly} disabled={noFF} onChange={(e) => setFFOnly(e.target.checked)} />
          --ff-only
        </label>
        <label className="field-row" title="Apply the changes without making a merge commit">
          <input type="checkbox" checked={squash} disabled={noFF} onChange={(e) => setSquash(e.target.checked)} />
          --squash
        </label>
        <label className="field-row" title="Merge, but stop before committing">
          <input type="checkbox" checked={noCommit} onChange={(e) => setNoCommit(e.target.checked)} />
          --no-commit
        </label>
      </div>
      <label className="field">
        <span>Commit message (optional)</span>
        <textarea className="input" rows={3} value={message} disabled={!canMessage} onChange={(e) => setMessage(e.target.value)} />
      </label>
    </Dialog>
  );
}

// ---- Rebase ----

export function openRebaseDialog(root: string, onto?: string) {
  return openDialog<void>((close) => <RebaseDialog root={root} initial={onto ?? ""} close={close} />);
}

function RebaseDialog({ root, initial, close }: { root: string; initial: string; close: () => void }) {
  const list = useBranchList(root);
  const [onto, setOnto] = useState(initial);
  const [branch, setBranch] = useState("");
  const [autostash, setAutostash] = useState(true);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!onto.trim() || busy) return;
    setBusy(true);
    try {
      const res = await BranchService.Rebase(root, { onto: onto.trim(), branch: branch.trim(), autostash });
      close();
      reportIntegrate(root, res, `Rebase onto ${onto.trim()}`);
    } catch (err) {
      setBusy(false);
      notifyError(`Rebase onto ${onto.trim()} failed`, err);
    }
  };

  return (
    <Dialog
      title="Rebase"
      onClose={close}
      width={480}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!onto.trim() || busy} onClick={submit}>
            Rebase
          </button>
        </>
      }
    >
      <label className="field">
        <span>Onto</span>
        <input className="input" list="bp-rebase-refs" value={onto} autoFocus spellCheck={false} onChange={(e) => setOnto(e.target.value)} />
        <RefOptions id="bp-rebase-refs" list={list} />
      </label>
      <label className="field">
        <span>Branch to rebase</span>
        <input className="input" list="bp-rebase-local" value={branch} placeholder={list?.head || "current branch"} spellCheck={false} onChange={(e) => setBranch(e.target.value)} />
        <datalist id="bp-rebase-local">
          {list?.local.map((b) => <option key={b.ref} value={b.name} />)}
        </datalist>
      </label>
      <label className="field-row" title="Stash local changes before the rebase and restore them after">
        <input type="checkbox" checked={autostash} onChange={(e) => setAutostash(e.target.checked)} />
        --autostash
      </label>
      <p className="muted small">Interactive rebase is in the Log (Interactive Rebase from Here…).</p>
    </Dialog>
  );
}

// ---- Checkout Tag or Revision ----

export function openCheckoutRevisionDialog(root: string) {
  return openDialog<void>((close) => <CheckoutRevisionDialog root={root} close={close} />);
}

function CheckoutRevisionDialog({ root, close }: { root: string; close: () => void }) {
  const list = useBranchList(root);
  const [rev, setRev] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const r = rev.trim();
    if (!r) return;
    try {
      await BranchService.ResolveCommit(root, r);
    } catch {
      setError(`${r} is not a tag, branch or commit`);
      return;
    }
    close();
    const local = list?.local.some((b) => b.name === r);
    await checkout(root, { ref: r, remote: false, newBranch: "" }, r);
    if (!local) notify({ kind: "info", title: "Detached HEAD", message: `You are not on a branch. Create one to keep new commits.` });
  };
  return (
    <Dialog
      title="Checkout Tag or Revision"
      onClose={close}
      width={440}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!rev.trim()} onClick={submit}>
            Checkout
          </button>
        </>
      }
    >
      <label className="field">
        <span>Tag, branch or commit hash</span>
        <input
          className="input"
          list="bp-rev-refs"
          value={rev}
          autoFocus
          spellCheck={false}
          onChange={(e) => {
            setRev(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
        />
        <RefOptions id="bp-rev-refs" list={list} />
      </label>
      {error && <p className="error-text small">{error}</p>}
    </Dialog>
  );
}

// ---- New Tag ----

export function openNewTagDialog(root: string, commit?: string) {
  return openDialog<void>((close) => <NewTagDialog root={root} initialCommit={commit ?? ""} close={close} />);
}

function NewTagDialog({ root, initialCommit, close }: { root: string; initialCommit: string; close: () => void }) {
  const [name, setName] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const [commit, setCommit] = useState(initialCommit || "HEAD");
  const [message, setMessage] = useState("");
  const [force, setForce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exists, setExists] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    const t = setTimeout(async () => {
      if (!name.trim()) {
        setError(null);
        setExists(false);
        return;
      }
      const [msg, ex] = await Promise.all([BranchService.ValidateTagName(root, name), BranchService.RefExists(root, `refs/tags/${name}`)]).catch(
        () => ["", false] as [string, boolean],
      );
      if (stale) return;
      setError(msg || null);
      setExists(ex);
    }, 150);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [root, name]);

  const blocked = !name.trim() || !!error || (exists && !force) || busy;
  const submit = async () => {
    if (blocked) return;
    if (exists && force) {
      const ok = await confirm({ title: "Replace Tag", message: `Tag '${name}' already exists. Move it to ${commit}?`, confirmLabel: "Replace", danger: true });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await BranchService.CreateTag(root, { name: name.trim(), commit: commit.trim(), message, force: exists && force });
      close();
      notify({ kind: "success", title: `Created tag ${name.trim()}`, message: "Push it with Push… (push tags) or from the branch popup." });
    } catch (err) {
      setBusy(false);
      notifyError("Could not create the tag", err);
    }
  };

  return (
    <Dialog
      title="Create New Tag"
      onClose={close}
      width={520}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className={`primary ${exists && force ? "danger" : ""}`} disabled={blocked} onClick={submit}>
            Create Tag
          </button>
        </>
      }
    >
      <label className="field">
        <span>Tag name</span>
        <input ref={nameRef} className="input" value={name} autoFocus spellCheck={false} onChange={(e) => setName(e.target.value)} />
      </label>
      {error && <p className="error-text small">{error}</p>}
      {!error && <TagNameHint name={name} onFix={setName} />}
      {exists && !error && (
        <label className="field-row bp-warn small">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Tag '{name}' exists — replace it
        </label>
      )}
      <ExistingTags root={root} name={name} onPick={setName} inputRef={nameRef} />
      <label className="field">
        <span>Commit</span>
        <input className="input" value={commit} spellCheck={false} onChange={(e) => setCommit(e.target.value)} />
      </label>
      <label className="field">
        <span>Message (makes an annotated tag)</span>
        <textarea className="input" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
    </Dialog>
  );
}
