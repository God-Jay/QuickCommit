import { BranchService, RemoteService } from "../../../bindings/quickcommit";
import type { BranchEntry, TagEntry } from "../../../bindings/quickcommit/internal/git/models";
import type { Branches } from "./common";
import { runAction } from "../../actions";
import { hotkeyLabel } from "../../hotkeys";
import { confirm, prompt } from "../../ui/confirm";
import type { MenuItem } from "../../ui/ContextMenu";
import { notify, notifyError } from "../../ui/toast";
import { checkout } from "./checkout";
import { reportIntegrate, short } from "./common";
import { openCompareDialog, openWorktreeDiffDialog } from "./CompareDialog";
import { openNewBranchDialog } from "./NewBranchDialog";

export type PopupItem = { kind: "local"; b: BranchEntry } | { kind: "remote"; b: BranchEntry } | { kind: "tag"; t: TagEntry };

const run = async (title: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    notifyError(title, err);
  }
};

export async function mergeInto(root: string, branch: string, current: string) {
  await run(`Merge of ${branch} failed`, async () => reportIntegrate(root, await BranchService.Merge(root, { branch, noFF: false, ffOnly: false, squash: false, noCommit: false, message: "" }), `Merge of ${branch} into ${current}`));
}

export async function rebaseOnto(root: string, onto: string, branch = "") {
  await run(`Rebase onto ${onto} failed`, async () => reportIntegrate(root, await BranchService.Rebase(root, { onto, branch, autostash: false }), `Rebase onto ${onto}`));
}

async function pullInto(root: string, b: BranchEntry, rebase: boolean) {
  await run(`Pull of ${b.name} failed`, async () =>
    reportIntegrate(root, await RemoteService.Pull(root, { remote: b.remote, branch: b.short, rebase, ffOnly: false, noCommit: false, squash: false }), `Pull of ${b.name}`),
  );
}

/** Checkout and Rebase onto Current: rebase the branch onto the current one, leaving it checked out. */
async function checkoutAndRebase(root: string, item: PopupItem & { kind: "local" | "remote" }, list: Branches, current: string) {
  let local = item.b.name;
  if (item.kind === "remote") {
    local = item.b.short;
    if (!list.local.some((b) => b.name === local)) {
      try {
        await BranchService.NewBranch(root, { name: local, startPoint: item.b.name, checkout: false, overwrite: false });
      } catch (err) {
        notifyError(`Could not create ${local}`, err);
        return;
      }
    }
  }
  await rebaseOnto(root, current, local);
}

async function renameBranch(root: string, b: BranchEntry) {
  const to = await prompt({
    title: "Rename Branch",
    label: `New name for '${b.name}'`,
    initial: b.name,
    confirmLabel: "Rename",
    validate: (v) => (!v.trim() ? "Enter a name" : v.trim() === b.name ? "Enter a different name" : /\s/.test(v.trim()) ? "Branch names can't contain spaces" : null),
  });
  if (!to) return;
  await run("Rename failed", async () => {
    await BranchService.Rename(root, b.name, to.trim());
    notify({ kind: "success", title: `Renamed ${b.name} to ${to.trim()}` });
  });
}

/** Deletes a local branch: merged ones at once (with Restore), unmerged ones after a danger confirmation. */
export async function deleteLocalBranch(root: string, name: string, hash: string) {
  try {
    let out = await BranchService.Delete(root, name, false);
    if (out?.notMerged) {
      const commits = out.commits ?? [];
      const ok = await confirm({
        title: "Delete Unmerged Branch",
        message: `'${name}' has ${commits.length === 50 ? "50 or more" : commits.length} commit${commits.length === 1 ? "" : "s"} that the current branch doesn't have. Delete it anyway? These commits stay reachable only through the reflog.`,
        details: commits.map((c) => `${short(c.hash)}  ${c.subject}`),
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      out = await BranchService.Delete(root, name, true);
    }
    notify({
      kind: "success",
      title: `Deleted branch ${name}`,
      message: `It pointed at ${short(hash)}.`,
      actions: [
        {
          label: "Restore",
          onClick: () => run("Restore failed", () => BranchService.NewBranch(root, { name, startPoint: hash, checkout: false, overwrite: false })),
        },
      ],
    });
  } catch (err) {
    notifyError(`Could not delete ${name}`, err);
  }
}

export async function deleteRemoteBranch(root: string, b: BranchEntry) {
  const ok = await confirm({
    title: "Delete Remote Branch",
    message: `Delete branch '${b.short}' on remote '${b.remote}'? This removes it for everyone who uses this remote.`,
    details: [`${b.name}  (${short(b.hash)} ${b.subject})`],
    confirmLabel: "Delete on Remote",
    danger: true,
  });
  if (!ok) return;
  await run(`Could not delete ${b.name}`, async () => {
    await RemoteService.DeleteRemoteBranch(root, b.remote, b.short);
    notify({ kind: "success", title: `Deleted ${b.name}` });
  });
}

async function deleteTag(root: string, t: TagEntry) {
  const ok = await confirm({ title: "Delete Tag", message: `Delete the local tag '${t.name}'?`, details: [`${t.name} → ${short(t.hash)} ${t.subject}`], confirmLabel: "Delete", danger: true });
  if (!ok) return;
  await run(`Could not delete ${t.name}`, async () => {
    await BranchService.DeleteTag(root, t.name);
    notify({ kind: "success", title: `Deleted tag ${t.name}` });
  });
}

async function deleteRemoteTag(root: string, remote: string, t: TagEntry) {
  const ok = await confirm({
    title: "Delete Tag on Remote",
    message: `Delete tag '${t.name}' on remote '${remote}'? This removes it for everyone who uses this remote.`,
    confirmLabel: "Delete on Remote",
    danger: true,
  });
  if (!ok) return;
  await run(`Could not delete ${t.name} on ${remote}`, async () => {
    await RemoteService.DeleteRemoteTag(root, remote, t.name);
    notify({ kind: "success", title: `Deleted tag ${t.name} on ${remote}` });
  });
}

async function pushTag(root: string, remote: string, t: TagEntry) {
  await run(`Could not push ${t.name}`, async () => {
    await RemoteService.PushTag(root, remote, t.name);
    notify({ kind: "success", title: `Pushed tag ${t.name} to ${remote}` });
  });
}

function upstreamMenu(root: string, b: BranchEntry, list: Branches): MenuItem[] {
  const set = (up: string) => run("Could not set the upstream", async () => {
    await BranchService.SetUpstream(root, b.name, up);
    notify({ kind: "success", title: `${b.name} now tracks ${up}` });
  });
  const remotes = [...list.remote].sort((x, y) => Number(y.short === b.name) - Number(x.short === b.name) || x.name.localeCompare(y.name));
  const items: MenuItem[] = remotes.slice(0, 20).map((r) => ({ label: r.name, disabled: r.name === b.upstream, onClick: () => set(r.name) }));
  items.push({ separator: true });
  items.push({
    label: "Other…",
    onClick: async () => {
      const up = await prompt({ title: "Set Upstream", label: `Upstream branch for '${b.name}' (e.g. origin/main)`, initial: b.upstream, confirmLabel: "Set" });
      if (up?.trim()) set(up.trim());
    },
  });
  return items;
}

function setFavorite(root: string, ref: string, fav: boolean, reload: () => void) {
  BranchService.SetFavorite(root, ref, fav).then(reload, (err) => notifyError("Could not update favourites", err));
}

/**
 * The submenu of one branch or tag in the branch popup. close() closes the
 * popup; reload() refreshes it (for favourites).
 */
export function itemMenu(root: string, list: Branches, item: PopupItem, close: () => void, reload: () => void): MenuItem[] {
  const current = list.head || "HEAD";
  const act = (fn: () => unknown) => () => {
    close();
    fn();
  };
  const favs = new Set(list.favorites ?? []);

  if (item.kind === "tag") {
    const t = item.t;
    const remotes = list.remotes ?? [];
    return [
      { label: "Checkout", onClick: act(() => checkout(root, { ref: t.name, remote: false, newBranch: "" })) },
      { label: `New Branch from '${t.name}'…`, onClick: act(() => openNewBranchDialog(root, t.name)) },
      { separator: true },
      { label: `Compare with '${current}'`, onClick: act(() => openCompareDialog(root, current, t.name)) },
      { label: "Show Diff with Working Tree", onClick: act(() => openWorktreeDiffDialog(root, t.name)) },
      { label: `Merge into '${current}'`, disabled: !list.head, onClick: act(() => mergeInto(root, t.name, current)) },
      { separator: true },
      remotes.length === 1
        ? { label: `Push to '${remotes[0]}'`, onClick: act(() => pushTag(root, remotes[0], t)) }
        : { label: "Push to", disabled: remotes.length === 0, submenu: remotes.map((r) => ({ label: r, onClick: act(() => pushTag(root, r, t)) })) },
      { separator: true },
      { label: "Delete", danger: true, onClick: act(() => deleteTag(root, t)) },
      remotes.length === 1
        ? { label: `Delete on '${remotes[0]}'`, danger: true, onClick: act(() => deleteRemoteTag(root, remotes[0], t)) }
        : { label: "Delete on Remote", danger: true, disabled: remotes.length === 0, submenu: remotes.map((r) => ({ label: r, danger: true, onClick: act(() => deleteRemoteTag(root, r, t)) })) },
    ];
  }

  const b = item.b;
  const isCurrent = item.kind === "local" && b.current;
  const fav = favs.has(b.ref);
  const common: MenuItem[] = [
    { label: `Compare with '${current}'`, disabled: isCurrent, onClick: act(() => openCompareDialog(root, current, b.name)) },
    { label: "Show Diff with Working Tree", onClick: act(() => openWorktreeDiffDialog(root, b.name)) },
    { separator: true },
    { label: `Rebase '${current}' onto '${b.name}'`, disabled: isCurrent || !list.head, onClick: act(() => rebaseOnto(root, b.name)) },
    { label: `Merge '${b.name}' into '${current}'`, disabled: isCurrent || !list.head, onClick: act(() => mergeInto(root, b.name, current)) },
  ];

  if (item.kind === "remote") {
    return [
      { label: "Checkout", onClick: act(() => checkout(root, { ref: b.name, remote: true, newBranch: "" }, b.name)) },
      { label: `New Branch from '${b.name}'…`, onClick: act(() => openNewBranchDialog(root, b.name)) },
      { label: `Checkout and Rebase onto '${current}'`, disabled: !list.head, onClick: act(() => checkoutAndRebase(root, item, list, current)) },
      { separator: true },
      ...common,
      { separator: true },
      { label: `Pull into '${current}' Using Rebase`, disabled: !list.head, onClick: act(() => pullInto(root, b, true)) },
      { label: `Pull into '${current}' Using Merge`, disabled: !list.head, onClick: act(() => pullInto(root, b, false)) },
      { separator: true },
      { label: fav ? "Remove from Favorites" : "Add to Favorites", onClick: () => setFavorite(root, b.ref, !fav, reload) },
      { label: "Delete on Remote", danger: true, onClick: act(() => deleteRemoteBranch(root, b)) },
    ];
  }

  return [
    { label: "Checkout", disabled: isCurrent, onClick: act(() => checkout(root, { ref: b.name, remote: false, newBranch: "" })) },
    { label: `New Branch from '${b.name}'…`, onClick: act(() => openNewBranchDialog(root, b.name)) },
    { label: `Checkout and Rebase onto '${current}'`, disabled: isCurrent || !list.head, onClick: act(() => checkoutAndRebase(root, item, list, current)) },
    { separator: true },
    ...common,
    { separator: true },
    { label: "Push…", shortcut: isCurrent ? hotkeyLabel("mod+shift+k") : undefined, onClick: act(() => runAction("push.open", root, { branch: b.name })) },
    { label: "Rename…", onClick: act(() => renameBranch(root, b)) },
    { label: b.upstream ? `Upstream: ${b.upstream}` : "Set Upstream", submenu: upstreamMenu(root, b, list) },
    b.upstream && {
      label: "Unset Upstream",
      onClick: act(() =>
        run("Could not unset the upstream", async () => {
          await BranchService.UnsetUpstream(root, b.name);
          notify({ kind: "success", title: `${b.name} no longer tracks ${b.upstream}` });
        }),
      ),
    },
    { separator: true },
    { label: fav ? "Remove from Favorites" : "Add to Favorites", onClick: () => setFavorite(root, b.ref, !fav, reload) },
    { label: "Delete", danger: true, disabled: isCurrent, onClick: act(() => deleteLocalBranch(root, b.name, b.hash)) },
  ].filter(Boolean) as MenuItem[];
}
