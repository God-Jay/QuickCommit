import { useEffect, useState } from "react";
import { BranchService, RemoteService } from "../../../bindings/quickcommit";
import type { Change, CommitInfo, OutgoingChanges, PushOptions, PushTarget } from "../../../bindings/quickcommit/internal/git/models";
import { hotkeyLabel } from "../../hotkeys";
import { getSettings } from "../../settings";
import { confirm } from "../../ui/confirm";
import { showContextMenu } from "../../ui/ContextMenu";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { ChevronDown } from "../../icons";
import { errorMessage, usePersistentState, usePrefersDark } from "../../util";
import { CommitRow, FileRow, reportIntegrate } from "../branches";
import { diffSides } from "../branches/FilesDiff";
import { RevisionDiff } from "../RevisionDiff";
import "./remote.css";

export interface PushDialogOptions {
  /** Push only up to this commit (Log: Push All up to Here…). */
  upTo?: string;
  /** Push this local branch instead of the current one. */
  branch?: string;
}

export async function openPushDialog(root: string, opts?: PushDialogOptions) {
  let info: PushTarget | null;
  try {
    info = await RemoteService.PushInfo(root, opts?.branch ?? "");
  } catch (err) {
    notifyError("Cannot push", err);
    return;
  }
  if (!info) return;
  if (!info.branch && !opts?.upTo) {
    notify({ kind: "error", title: "Nothing to push", message: "HEAD is detached. Check out a branch, or push a commit from the Log." });
    return;
  }
  if ((info.remotes ?? []).length === 0) {
    notify({ kind: "error", title: "No remotes", message: "Add a remote first (branch popup → Manage Remotes…)." });
    return;
  }
  await openDialog<void>((close) => <PushDialog root={root} info={info!} upTo={opts?.upTo} close={close} />);
}

const BRANCH_KEY = "branch";

/** The file whose diff is shown: under the branch row (all commits) or under one commit. */
interface Selection {
  key: string; // BRANCH_KEY or a commit hash
  from: string;
  to: string;
  change: Change;
}

function commitSelection(c: CommitInfo, change: Change): Selection {
  return { key: c.hash, from: c.parents?.[0] ?? "", to: c.hash, change };
}

function PushDialog({ root, info, upTo, close }: { root: string; info: PushTarget; upTo?: string; close: () => void }) {
  const dark = usePrefersDark();
  const [remote, setRemote] = useState(info.remote);
  const [target, setTarget] = useState(info.target || info.branch);
  const [commits, setCommits] = useState<CommitInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, Change[] | null>>({});
  // All outgoing commits together, shown under the branch row.
  const [all, setAll] = useState<OutgoingChanges | null>(null);
  const [allOpen, setAllOpen] = useState(true);
  const [selected, setSelected] = useState<Selection | null>(null);
  // As in GoLand, remembered between pushes: whether to push tags, and which.
  // All = git push --tags; Current Branch = --follow-tags (annotated tags on the pushed commits).
  const [pushTags, setPushTags] = usePersistentState("qc.push.tags", false);
  const [tagMode, setTagMode] = usePersistentState<"all" | "follow">("qc.push.tagMode", "all");
  const tags = pushTags ? tagMode : "";
  const [force, setForce] = useState(false);
  const [targetExists, setTargetExists] = useState(true);
  const [protectedBranches, setProtected] = useState<string[]>([]);
  const source = upTo || info.branch;

  useEffect(() => {
    getSettings().then((s) => setProtected(s.protectedBranches ?? []));
  }, []);

  // Commits to push, for the chosen target.
  useEffect(() => {
    let stale = false;
    const t = setTimeout(() => {
      Promise.all([
        RemoteService.Outgoing(root, source, remote, target.trim()),
        RemoteService.OutgoingChanges(root, source, remote, target.trim()),
        BranchService.RefExists(root, `refs/remotes/${remote}/${target.trim()}`),
      ])
        .then(([c, a, exists]) => {
          if (stale) return;
          setCommits(c ?? []);
          setAll(a);
          setTargetExists(exists);
          setLoadError(null);
          // Show the branch's files first, as GoLand does; keep the file shown if it is still there.
          const files = a?.changes ?? [];
          setSelected((sel) => {
            if (sel && sel.key !== BRANCH_KEY) return sel;
            const change = files.find((f) => f.path === sel?.change.path) ?? files[0];
            return change ? { key: BRANCH_KEY, from: a!.from, to: source, change } : null;
          });
        })
        .catch((err) => !stale && setLoadError(errorMessage(err)));
    }, 200);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [root, source, remote, target]);

  const toggle = async (c: CommitInfo) => {
    if (expanded[c.hash] !== undefined) {
      const next = { ...expanded };
      delete next[c.hash];
      return setExpanded(next);
    }
    setExpanded({ ...expanded, [c.hash]: null });
    try {
      const files = (await BranchService.Changes(root, c.parents?.[0] ?? "", c.hash)) ?? [];
      setExpanded((e) => ({ ...e, [c.hash]: files }));
      if (!selected && files[0]) setSelected(commitSelection(c, files[0]));
    } catch {
      setExpanded((e) => ({ ...e, [c.hash]: [] }));
    }
  };

  const isProtected = protectedBranches.includes(target.trim());
  const setUpstream = !upTo && !info.hasUpstream;

  const push = async () => {
    const opts: PushOptions = { remote, source, target: target.trim(), setUpstream, tags, forceWithLease: force };
    if (force) {
      const ok = await confirm({
        title: "Force Push",
        message: `Force push ${source} to ${remote}/${opts.target}? Commits on the remote that aren't in ${source} will be removed from that branch (only if nobody pushed since your last fetch: --force-with-lease).`,
        confirmLabel: "Force Push",
        danger: true,
      });
      if (!ok) return;
    }
    close();
    await runPush(root, opts, info.current && !upTo);
  };

  const title = upTo ? `Push Commits up to ${upTo.slice(0, 8)}` : `Push ${info.branch}`;
  const n = commits?.length ?? 0;
  const allFiles = all?.changes ?? [];
  return (
    <Dialog
      title={title}
      onClose={close}
      width={960}
      height={620}
      footer={
        <>
          <span className="field-row rm-footer-opt">
            <label className="field-row" title="Push tags along with the commits">
              <input type="checkbox" checked={pushTags} onChange={(e) => setPushTags(e.target.checked)} />
              Push tags:
            </label>
            <button
              type="button"
              className="rm-tag-mode"
              aria-haspopup="menu"
              aria-label="Which tags to push"
              disabled={!pushTags}
              title={tagMode === "all" ? "Every local tag (git push --tags)" : "Annotated tags on the pushed commits (git push --follow-tags)"}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                showContextMenu(
                  { clientX: r.left, clientY: r.bottom + 2 },
                  [
                    { label: "All", checked: tagMode === "all", onClick: () => setTagMode("all") },
                    { label: "Current Branch", checked: tagMode === "follow", onClick: () => setTagMode("follow") },
                  ],
                  { minWidth: r.width },
                );
              }}
            >
              <span>{tagMode === "all" ? "All" : "Current Branch"}</span>
              <ChevronDown size={14} />
            </button>
          </span>
          <label className="field-row rm-footer-opt" title={isProtected ? `${target} is a protected branch` : "Uses --force-with-lease"}>
            <input type="checkbox" checked={force && !isProtected} disabled={isProtected} onChange={(e) => setForce(e.target.checked)} />
            Force push{isProtected ? " (protected branch)" : ""}
          </label>
          <span className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className={`primary ${force && !isProtected ? "danger" : ""}`} disabled={!target.trim() || (n === 0 && !tags && targetExists)} onClick={push} title={hotkeyLabel("mod+enter")}>
            {force && !isProtected ? "Force Push" : "Push"}
          </button>
        </>
      }
    >
      <div className="rm-push">
        <div className="rm-push-target">
          <span className="rm-source">{upTo ? upTo.slice(0, 8) : info.branch}</span>
          <span className="muted">→</span>
          <select className="input" value={remote} onChange={(e) => setRemote(e.target.value)}>
            {(info.remotes ?? []).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <span className="muted">:</span>
          <input className="input rm-target-input" value={target} spellCheck={false} onChange={(e) => setTarget(e.target.value)} />
          {!targetExists && <span className="badge rm-new">New</span>}
          {setUpstream && !targetExists && <span className="muted small">will be set as upstream</span>}
        </div>
        <div className="rm-push-body">
          <div className="rm-commits">
            {loadError && <div className="bp-empty error-text">{loadError}</div>}
            {!commits && !loadError && <div className="bp-empty">Loading…</div>}
            {commits && n === 0 && <div className="bp-empty">Nothing to push: {remote}/{target} already has these commits.</div>}
            {commits && n > 0 && (
              <div>
                <div className={`bp-row ${selected?.key === BRANCH_KEY && !allOpen ? "selected" : ""}`} onClick={() => setAllOpen(!allOpen)} title="All files the push changes">
                  <span className={`rm-twisty ${allOpen ? "open" : ""}`}>›</span>
                  <span className="rm-source">{upTo ? upTo.slice(0, 8) : info.branch}</span>
                  <span className="bp-name">
                    → {remote} : {target.trim()}
                  </span>
                  <span className="bp-dim">
                    {all ? `${allFiles.length} ${allFiles.length === 1 ? "file" : "files"} · ` : ""}
                    {n} {n === 1 ? "commit" : "commits"}
                  </span>
                </div>
                {allOpen &&
                  allFiles.map((f) => (
                    <FileRow
                      key={f.path}
                      change={f}
                      indent={20}
                      selected={selected?.key === BRANCH_KEY && selected.change.path === f.path}
                      onClick={() => setSelected({ key: BRANCH_KEY, from: all!.from, to: source, change: f })}
                    />
                  ))}
              </div>
            )}
            {commits?.map((c) => {
              const files = expanded[c.hash];
              return (
                <div key={c.hash}>
                  <CommitRow
                    commit={c}
                    hash={false}
                    selected={selected?.key === c.hash && !files}
                    onClick={() => toggle(c)}
                    prefix={<span className={`rm-twisty ${files !== undefined ? "open" : ""}`}>›</span>}
                  />
                  {files === null && <div className="bp-empty rm-indent">Loading…</div>}
                  {files?.map((f) => (
                    <FileRow
                      key={f.path}
                      change={f}
                      indent={20}
                      selected={selected?.key === c.hash && selected.change.path === f.path}
                      onClick={() => setSelected(commitSelection(c, f))}
                    />
                  ))}
                </div>
              );
            })}
          </div>
          <div className="bp-diff">
            {selected ? (
              <RevisionDiff root={root} path={selected.change.path} dark={dark} {...diffSides(selected.change, selected.from, selected.to)} />
            ) : (
              <div className="diff-placeholder">{n > 0 ? "Select a file to see its diff" : ""}</div>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** Pushes, and when rejected as non-fast-forward offers Merge or Rebase, then pushes again. */
async function runPush(root: string, opts: PushOptions, canIntegrate: boolean) {
  try {
    const res = await RemoteService.Push(root, opts);
    if (res?.status === "ok") {
      notify({ kind: "success", title: `Pushed to ${opts.remote}/${opts.target}` });
      return;
    }
    if (res?.status !== "rejected") return;
    if (!canIntegrate) {
      notify({ kind: "error", title: "Push rejected", message: `${opts.remote}/${opts.target} has commits that ${opts.source} doesn't have. Update the branch, then push again.\n${res.output}` });
      return;
    }
    const choice = await openDialog<"merge" | "rebase">((close) => (
      <Dialog
        title="Push Rejected"
        onClose={() => close()}
        width={500}
        footer={
          <>
            <button onClick={() => close()}>Cancel</button>
            <button onClick={() => close("merge")}>Merge</button>
            <button className="primary" onClick={() => close("rebase")}>
              Rebase
            </button>
          </>
        }
      >
        <p className="dialog-message">
          {opts.remote}/{opts.target} has commits that {opts.source || "your branch"} doesn't have. Integrate them, then push again?
        </p>
        <pre className="rm-output">{res.output}</pre>
      </Dialog>
    ));
    if (!choice) return;
    const pulled = await RemoteService.Pull(root, { remote: opts.remote, branch: opts.target, rebase: choice === "rebase", ffOnly: false, noCommit: false, squash: false });
    if (!pulled || (pulled.status !== "ok" && pulled.status !== "upToDate")) {
      reportIntegrate(root, pulled, choice === "rebase" ? "Rebase" : "Merge");
      return;
    }
    const again = await RemoteService.Push(root, opts);
    if (again?.status === "ok") notify({ kind: "success", title: `Pushed to ${opts.remote}/${opts.target}`, message: `After ${choice === "rebase" ? "rebasing" : "merging"} the remote changes.` });
    else notify({ kind: "error", title: "Push rejected again", message: again?.output });
  } catch (err) {
    notifyError("Push failed", err);
  }
}
