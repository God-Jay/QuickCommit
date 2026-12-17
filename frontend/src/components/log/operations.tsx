import { useRef, useState } from "react";
import { GitService, LogService } from "../../../bindings/quickcommit";
import { RefKind, ResetMode, State, Status, type HistoryOutcome } from "../../../bindings/quickcommit/internal/git/models";
import { hasAction, runAction } from "../../actions";
import { confirm, prompt } from "../../ui/confirm";
import type { MenuItem } from "../../ui/ContextMenu";
import { Dialog, openDialog } from "../../ui/Dialog";
import { ExistingTags } from "../../ui/ExistingTags";
import { TagNameHint } from "../../ui/TagNameHint";
import { notify, notifyError } from "../../ui/toast";
import { WORKTREE } from "../RevisionDiff";
import { openChanges } from "./ChangesWindow";
import type { SelectedRow } from "./DetailsPane";
import { copyText, shortHash } from "./model";
import { openRebaseDialog } from "./RebaseDialog";
import { openRepositoryDialog } from "./RepositoryDialog";

export interface OpContext {
  root: string;
  /** Selected rows in Log order (newest first). */
  rows: SelectedRow[];
  headHash: string;
  dark: boolean;
  /** "Branch 'x'" and "Tag 'x'" submenus for the refs of the one selected commit (refs.menu). */
  refItems?: MenuItem[];
}

const label = (r: SelectedRow) => `${shortHash(r.row.commit.hash)} ${r.row.commit.subject}`;

/** The branches and tags of a commit that get a submenu (not a detached HEAD). */
export function menuRefs(r: SelectedRow) {
  return (r.row.commit.refs ?? []).filter((x) => x.kind !== RefKind.RefHead).map((x) => ({ name: x.name, kind: x.kind }));
}

/** The commit context menu of the Log. */
export function commitMenu(ctx: OpContext): MenuItem[] {
  const { rows } = ctx;
  const one = rows.length === 1 ? rows[0] : null;
  const hashes = rows.map((r) => r.row.commit.hash);
  const allOnHead = rows.every((r) => r.row.onHead);
  const anyOnHead = rows.some((r) => r.row.onHead);
  const hasParent = !!one && (one.row.commit.parents?.length ?? 0) > 0;
  const items: (MenuItem | false)[] = [
    { label: rows.length > 1 ? "Copy Revision Numbers" : "Copy Revision Number", onClick: () => copyText(hashes.join(" "), "Copied") },
    { label: "Create Patch…", onClick: () => createPatch(ctx) },
    { label: "Cherry-Pick", disabled: anyOnHead, onClick: () => cherryPick(ctx) },
    { separator: true },
    { label: "Checkout Revision", disabled: !one || one.row.commit.hash === ctx.headHash, onClick: () => one && checkoutRevision(ctx.root, one.row.commit.hash) },
    { label: "Show Repository at Revision", disabled: !one, onClick: () => one && openRepositoryDialog(ctx.root, one.row.commit.hash, ctx.dark) },
    { label: "Compare with Local", disabled: !one, onClick: () => one && compareWithLocal(ctx, one) },
    { separator: true },
    { label: "Reset Current Branch to Here…", disabled: !one, onClick: () => one && resetTo(ctx.root, one) },
    { label: rows.length > 1 ? "Revert Commits" : "Revert Commit", onClick: () => revert(ctx) },
    { label: "Edit Commit Message…", disabled: !one || !allOnHead, onClick: () => one && editMessage(ctx, one) },
    one
      ? { label: "Fixup…", disabled: !allOnHead || !hasParent, onClick: () => fixup(ctx, one, false) }
      : { label: "Squash Commits…", disabled: !allOnHead || rows.length < 2, onClick: () => squashSelected(ctx) },
    !!one && { label: "Squash Into…", disabled: !allOnHead || !hasParent, onClick: () => fixup(ctx, one, true) },
    { label: rows.length > 1 ? "Drop Commits" : "Drop Commit", disabled: !allOnHead, danger: true, onClick: () => drop(ctx) },
    { label: "Interactive Rebase from Here…", disabled: !one || !allOnHead, onClick: () => one && interactiveRebase(ctx, one) },
    { separator: true },
    { label: "Push All up to Here…", disabled: !one || !allOnHead, onClick: () => one && runAction("push.open", ctx.root, { upTo: one.row.commit.hash }) },
    { separator: true },
    ...(one ? (ctx.refItems ?? []) : []),
    { label: "New Branch…", disabled: !one, onClick: () => one && newBranch(ctx.root, one.row.commit.hash) },
    { label: "New Tag…", disabled: !one, onClick: () => one && newTag(ctx.root, one.row.commit.hash) },
  ];
  return items.filter(Boolean) as MenuItem[];
}

// ---- results -------------------------------------------------------------

const opName: Record<string, string> = {
  [State.StateRebasing]: "Rebase",
  [State.StateCherryPicking]: "Cherry-pick",
  [State.StateReverting]: "Revert",
  [State.StateMerging]: "Merge",
};

/** Reports how a cherry-pick, revert or rebase ended. */
export function reportOutcome(root: string, o: HistoryOutcome | null | undefined, success: string) {
  if (!o) return;
  if (!o.stopped) {
    notify({ kind: "success", title: success });
    return;
  }
  const what = opName[o.state] ?? "The operation";
  const canResolve = hasAction("conflicts.open");
  if (canResolve) runAction("conflicts.open", root);
  notify({
    kind: "info",
    title: o.conflict ? `${what} stopped on conflicts` : `${what} stopped for editing`,
    message: o.conflict
      ? "Resolve the conflicts, then continue (or abort) the operation."
      : "Change the commit as you like (e.g. amend it), then continue the rebase.",
    actions: canResolve ? [{ label: "Resolve…", onClick: () => runAction("conflicts.open", root) }] : undefined,
  });
}

async function run<T>(title: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    notifyError(title, err);
    return undefined;
  }
}

/**
 * History rewriting: warn when the oldest rewritten commit is already on the
 * upstream branch (rewriting it needs a force push).
 */
async function guardRewrite(root: string, oldest: string, action: string): Promise<boolean> {
  const info = await run("Could not check the upstream branch", () => LogService.Pushed(root, [oldest]));
  if (info === undefined) return false; // the error was shown
  if (!info) return true;
  if ((info.pushed?.length ?? 0) === 0) return true;
  return confirm({
    title: "Commits Already Pushed",
    message: `These commits are already on ${info.upstream}. ${action} rewrites them: you will have to force-push, and anyone who fetched them will have to recover.`,
    confirmLabel: action,
    danger: true,
  });
}

const oldestOf = (rows: SelectedRow[]) => rows.reduce((a, b) => (b.index > a.index ? b : a));

// ---- simple operations ---------------------------------------------------

async function checkoutRevision(root: string, hash: string) {
  try {
    await LogService.CheckoutRevision(root, hash);
    notify({ kind: "success", title: `Checked out ${shortHash(hash)}`, message: "HEAD is detached." });
  } catch (err) {
    notifyError("Checkout failed", err);
  }
}

async function cherryPick(ctx: OpContext) {
  const hashes = ctx.rows.map((r) => r.row.commit.hash);
  const o = await run("Cherry-pick failed", () => LogService.CherryPick(ctx.root, hashes));
  reportOutcome(ctx.root, o, hashes.length > 1 ? `Cherry-picked ${hashes.length} commits` : `Cherry-picked ${shortHash(hashes[0])}`);
}

async function revert(ctx: OpContext) {
  const hashes = ctx.rows.map((r) => r.row.commit.hash);
  const o = await run("Revert failed", () => LogService.Revert(ctx.root, hashes));
  reportOutcome(ctx.root, o, hashes.length > 1 ? `Reverted ${hashes.length} commits` : `Reverted ${shortHash(hashes[0])}`);
}

async function compareWithLocal(ctx: OpContext, r: SelectedRow) {
  const hash = r.row.commit.hash;
  const files = await run("Compare failed", () => LogService.ChangedFiles(ctx.root, hash, WORKTREE));
  if (!files) return;
  if (files.length === 0) {
    notify({ kind: "info", title: "No differences", message: `The working tree matches ${shortHash(hash)}.` });
    return;
  }
  openChanges({ root: ctx.root, title: `Changes between ${shortHash(hash)} and local`, files, from: hash, to: WORKTREE });
}

async function createPatch(ctx: OpContext) {
  // Oldest first, like a patch series.
  const hashes = [...ctx.rows].sort((a, b) => b.index - a.index).map((r) => r.row.commit.hash);
  const choice = await openDialog<"save" | "copy">((close) => (
    <Dialog
      title="Create Patch"
      onClose={() => close()}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button onClick={() => close("copy")}>Copy to Clipboard</button>
          <button className="primary" onClick={() => close("save")}>
            Save to File…
          </button>
        </>
      }
    >
      <p className="dialog-message">
        A patch of {hashes.length > 1 ? `${hashes.length} commits` : `commit ${shortHash(hashes[0])}`} in <code>git format-patch</code> format.
      </p>
    </Dialog>
  ));
  if (choice === "copy") {
    const patch = await run("Create patch failed", () => LogService.Patch(ctx.root, hashes));
    if (patch !== undefined) copyText(patch, "Patch copied");
  } else if (choice === "save") {
    const name = `${shortHash(hashes[hashes.length - 1])}.patch`;
    const path = await run("Create patch failed", () => LogService.SavePatch(ctx.root, hashes, name));
    if (path) notify({ kind: "success", title: "Patch saved", message: path });
  }
}

// ---- reset ---------------------------------------------------------------

const RESET_MODES: { mode: ResetMode; label: string; help: string }[] = [
  { mode: ResetMode.ResetSoft, label: "Soft", help: "Keep the index and the working tree; the undone commits' changes stay staged." },
  { mode: ResetMode.ResetMixed, label: "Mixed", help: "Keep the working tree, reset the index: the changes stay, unstaged." },
  { mode: ResetMode.ResetHard, label: "Hard", help: "Discard every local change, staged or not. This cannot be undone." },
  { mode: ResetMode.ResetKeep, label: "Keep", help: "Reset the index and the files the commits changed, keep other local changes; refuses if they would be lost." },
];

async function resetTo(root: string, r: SelectedRow) {
  const hash = r.row.commit.hash;
  const snap = await GitService.Snapshot(root).catch(() => null);
  const branch = snap?.branch.head || "HEAD";
  const mode = await openDialog<ResetMode>((close) => <ResetDialog branch={branch} target={label(r)} close={close} />);
  if (!mode) return;
  if (mode === ResetMode.ResetHard) {
    // Re-read the local changes now: they are what gets lost.
    const fresh = await GitService.Snapshot(root).catch(() => null);
    const changed = (fresh?.changes ?? []).filter((c) => c.status !== Status.StatusUntracked).map((c) => c.path);
    const ok = await confirm({
      title: "Hard Reset",
      message:
        `Reset ${branch} to ${shortHash(hash)} and discard all local changes?` +
        (changed.length ? `\n\nThese files lose their changes:` : "\n\nThere are no local changes to tracked files."),
      details: changed,
      confirmLabel: "Reset --hard",
      danger: true,
    });
    if (!ok) return;
  }
  await run("Reset failed", async () => {
    await LogService.Reset(root, hash, mode);
    notify({ kind: "success", title: `${branch} reset to ${shortHash(hash)}`, message: `--${mode}` });
  });
}

function ResetDialog({ branch, target, close }: { branch: string; target: string; close: (m?: ResetMode) => void }) {
  const [mode, setMode] = useState<ResetMode>(ResetMode.ResetMixed);
  return (
    <Dialog
      title="Reset Current Branch to Here"
      onClose={() => close()}
      width={560}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button className={`primary ${mode === ResetMode.ResetHard ? "danger" : ""}`} onClick={() => close(mode)}>
            Reset
          </button>
        </>
      }
    >
      <p className="dialog-message">
        Move <strong>{branch}</strong> to <code>{target}</code>
      </p>
      <div className="lg-radios" role="radiogroup">
        {RESET_MODES.map((m) => (
          <label key={m.mode} className={`lg-radio ${mode === m.mode ? "on" : ""}`}>
            <input type="radio" name="reset-mode" checked={mode === m.mode} onChange={() => setMode(m.mode)} />
            <span>
              <strong>{m.label}</strong>
              <span className="muted"> — {m.help}</span>
            </span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}

// ---- history rewriting ---------------------------------------------------

async function editMessage(ctx: OpContext, r: SelectedRow) {
  const hash = r.row.commit.hash;
  const d = await run("Could not read the commit", () => LogService.Details(ctx.root, hash));
  if (!d) return;
  const msg = await prompt({
    title: `Edit Commit Message — ${shortHash(hash)}`,
    label: "Commit message",
    initial: d.message,
    multiline: true,
    confirmLabel: "Save",
    validate: (v) => (v.trim() ? null : "The message is empty"),
  });
  if (msg === null || msg.trim() === d.message.trim()) return;
  if (!(await guardRewrite(ctx.root, hash, "Edit Message"))) return;
  const o = await run("Edit commit message failed", () => LogService.EditMessage(ctx.root, hash, msg));
  reportOutcome(ctx.root, o, "Commit message changed");
}

/** Fixup (keep the parent's message) or Squash Into (edit the combined message) the commit into its parent. */
async function fixup(ctx: OpContext, r: SelectedRow, squash: boolean) {
  const hash = r.row.commit.hash;
  const parent = r.row.commit.parents?.[0];
  if (!parent) return;
  const [pd, cd] = await Promise.all([run("Could not read the commit", () => LogService.Details(ctx.root, parent)), run("Could not read the commit", () => LogService.Details(ctx.root, hash))]);
  if (!pd || !cd) return;
  let message = "";
  if (squash) {
    const m = await prompt({
      title: `Squash ${shortHash(hash)} into ${shortHash(parent)}`,
      label: "Message of the combined commit",
      initial: `${pd.message}\n\n${cd.message}`,
      multiline: true,
      confirmLabel: "Squash",
      validate: (v) => (v.trim() ? null : "The message is empty"),
    });
    if (m === null) return;
    message = m;
  } else {
    const ok = await confirm({
      title: "Fixup",
      message: `Meld ${shortHash(hash)} into its parent ${shortHash(parent)}, keeping the parent's message?`,
      details: [`${shortHash(parent)} ${firstLine(pd.message)}`, `${shortHash(hash)} ${firstLine(cd.message)}`],
      confirmLabel: "Fixup",
    });
    if (!ok) return;
  }
  if (!(await guardRewrite(ctx.root, parent, squash ? "Squash" : "Fixup"))) return;
  const o = await run(squash ? "Squash failed" : "Fixup failed", () => LogService.Squash(ctx.root, [parent, hash], message));
  reportOutcome(ctx.root, o, squash ? "Commits squashed" : `${shortHash(hash)} fixed up into ${shortHash(parent)}`);
}

async function squashSelected(ctx: OpContext) {
  const ordered = [...ctx.rows].sort((a, b) => b.index - a.index); // oldest first
  const details = await Promise.all(ordered.map((r) => LogService.Details(ctx.root, r.row.commit.hash).catch(() => null)));
  const m = await prompt({
    title: `Squash ${ordered.length} Commits`,
    label: `Message of the combined commit (it replaces ${shortHash(ordered[0].row.commit.hash)}; the others move up behind it)`,
    initial: details.map((d, i) => d?.message ?? ordered[i].row.commit.subject).join("\n\n"),
    multiline: true,
    confirmLabel: "Squash",
    validate: (v) => (v.trim() ? null : "The message is empty"),
  });
  if (m === null) return;
  if (!(await guardRewrite(ctx.root, ordered[0].row.commit.hash, "Squash"))) return;
  const o = await run("Squash failed", () =>
    LogService.Squash(
      ctx.root,
      ordered.map((r) => r.row.commit.hash),
      m,
    ),
  );
  reportOutcome(ctx.root, o, `${ordered.length} commits squashed`);
}

async function drop(ctx: OpContext) {
  const ok = await confirm({
    title: ctx.rows.length > 1 ? "Drop Commits" : "Drop Commit",
    message: `Remove ${ctx.rows.length > 1 ? "these commits" : "this commit"} from the current branch? The commits after ${ctx.rows.length > 1 ? "them" : "it"} are rebased.`,
    details: ctx.rows.map(label),
    confirmLabel: "Drop",
    danger: true,
  });
  if (!ok) return;
  if (!(await guardRewrite(ctx.root, oldestOf(ctx.rows).row.commit.hash, "Drop"))) return;
  const o = await run("Drop failed", () =>
    LogService.Drop(
      ctx.root,
      ctx.rows.map((r) => r.row.commit.hash),
    ),
  );
  reportOutcome(ctx.root, o, ctx.rows.length > 1 ? `${ctx.rows.length} commits dropped` : "Commit dropped");
}

async function interactiveRebase(ctx: OpContext, r: SelectedRow) {
  const hash = r.row.commit.hash;
  const plan = await run("Interactive rebase", () => LogService.RebasePlan(ctx.root, hash));
  if (!plan) return;
  const result = await openRebaseDialog(plan);
  if (!result) return;
  if (!(await guardRewrite(ctx.root, plan.base, "Rebase"))) return;
  const o = await run("Rebase failed", () => LogService.Rebase(ctx.root, plan.base, plan.head, result));
  reportOutcome(ctx.root, o, "Rebase finished");
}

// ---- branches and tags ---------------------------------------------------

async function newBranch(root: string, hash: string) {
  if (hasAction("branch.new")) {
    runAction("branch.new", root, hash);
    return;
  }
  const v = await openDialog<{ name: string; checkout: boolean }>((close) => <NewBranchDialog hash={hash} close={close} />);
  if (!v) return;
  await run("New branch failed", async () => {
    await LogService.CreateBranch(root, v.name, hash, v.checkout);
    notify({ kind: "success", title: `Branch ${v.name} created`, message: v.checkout ? "Checked out." : undefined });
  });
}

function NewBranchDialog({ hash, close }: { hash: string; close: (v?: { name: string; checkout: boolean }) => void }) {
  const [name, setName] = useState("");
  const [checkout, setCheckout] = useState(true);
  const bad = !name.trim() || /[\s~^:?*[\\]|\.\.|^-|\/$|\.lock$|@\{/.test(name.trim());
  const submit = () => !bad && close({ name: name.trim(), checkout });
  return (
    <Dialog
      title={`New Branch from ${shortHash(hash)}`}
      onClose={() => close()}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button className="primary" disabled={bad} onClick={submit}>
            Create
          </button>
        </>
      }
    >
      <label className="field">
        <span>Branch name</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      </label>
      <label className="toggle">
        <input type="checkbox" checked={checkout} onChange={(e) => setCheckout(e.target.checked)} />
        Checkout branch
      </label>
    </Dialog>
  );
}

async function newTag(root: string, hash: string) {
  const v = await openDialog<{ name: string; message: string }>((close) => <NewTagDialog root={root} hash={hash} close={close} />);
  if (!v) return;
  await run("New tag failed", async () => {
    await LogService.CreateTag(root, v.name, hash, v.message);
    notify({ kind: "success", title: `Tag ${v.name} created` });
  });
}

function NewTagDialog({ root, hash, close }: { root: string; hash: string; close: (v?: { name: string; message: string }) => void }) {
  const [name, setName] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const bad = !name.trim() || /[\s~^:?*[\\]|\.\.|^-|\/$|\.lock$|@\{/.test(name.trim());
  return (
    <Dialog
      title={`New Tag on ${shortHash(hash)}`}
      onClose={() => close()}
      footer={
        <>
          <button onClick={() => close()}>Cancel</button>
          <button className="primary" disabled={bad} onClick={() => close({ name: name.trim(), message })}>
            Create Tag
          </button>
        </>
      }
    >
      <label className="field">
        <span>Tag name</span>
        <input ref={nameRef} className="input" value={name} autoFocus spellCheck={false} onChange={(e) => setName(e.target.value)} />
      </label>
      <TagNameHint name={name} onFix={setName} />
      <ExistingTags root={root} name={name} onPick={setName} inputRef={nameRef} />
      <label className="field">
        <span>Message (optional: makes an annotated tag)</span>
        <textarea className="input" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
    </Dialog>
  );
}

function firstLine(s: string) {
  const i = s.indexOf("\n");
  return i < 0 ? s : s.slice(0, i);
}
