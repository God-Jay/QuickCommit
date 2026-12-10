import { useEffect, useState } from "react";
import type { Change, CommitInfo } from "../../../bindings/quickcommit/internal/git/models";
import { relativeTime } from "../../format";
import { RevisionDiff } from "../RevisionDiff";
import { short } from "./common";
import "./branches.css";

const STATUS_LETTER: Record<string, string> = { modified: "M", added: "A", deleted: "D", renamed: "R", conflict: "U", untracked: "?" };

/** One changed file row: status letter, name, directory. */
export function FileRow({ change, selected, onClick, indent = 0 }: { change: Change; selected?: boolean; onClick?: () => void; indent?: number }) {
  const slash = change.path.lastIndexOf("/");
  const name = change.path.slice(slash + 1);
  const dir = slash > 0 ? change.path.slice(0, slash) : "";
  return (
    <div
      className={`bp-row ${selected ? "selected" : ""}`}
      style={{ paddingLeft: 10 + indent }}
      onClick={onClick}
      title={change.origPath ? `${change.origPath} → ${change.path}` : change.path}
    >
      <span className={`bp-status st-${change.status}`}>{STATUS_LETTER[change.status] ?? "M"}</span>
      <span className={`bp-name st-${change.status}`}>{name}</span>
      {dir && <span className="bp-dim">{dir}</span>}
    </div>
  );
}

/** One commit row: short hash (unless hash is false), subject, author and age. */
export function CommitRow({
  commit,
  selected,
  onClick,
  prefix,
  hash = true,
}: {
  commit: CommitInfo;
  selected?: boolean;
  onClick?: () => void;
  prefix?: React.ReactNode;
  hash?: boolean; // show the short hash
}) {
  return (
    <div className={`bp-row ${selected ? "selected" : ""}`} onClick={onClick} title={`${commit.hash}\n${commit.author} <${commit.email}>`}>
      {prefix}
      {hash && <span className="bp-hash">{short(commit.hash)}</span>}
      <span className="bp-name">{commit.subject}</span>
      <span className="bp-dim">
        {commit.author} · {relativeTime(commit.time)}
      </span>
    </div>
  );
}

/** Sides of a revision diff for one change between from and to. */
export function diffSides(c: Change, from: string, to: string) {
  return {
    from: c.status === "added" ? "" : from,
    to: c.status === "deleted" ? "" : to,
    oldPath: c.origPath || undefined,
  };
}

/**
 * A file list on the left and the selected file's diff (from → to) on the
 * right. to may be WORKTREE.
 */
export function FilesDiff({ root, files, from, to, dark, empty = "No changed files" }: { root: string; files: Change[]; from: string; to: string; dark: boolean; empty?: string }) {
  const [sel, setSel] = useState<string | null>(files[0]?.path ?? null);
  useEffect(() => {
    setSel((s) => (s && files.some((f) => f.path === s) ? s : (files[0]?.path ?? null)));
  }, [files]);
  const current = files.find((f) => f.path === sel);
  return (
    <div className="bp-split">
      <div className="bp-list" tabIndex={0} onKeyDown={(e) => moveSelection(e, files, sel, setSel)}>
        {files.length === 0 && <div className="bp-empty">{empty}</div>}
        {files.map((f) => (
          <FileRow key={f.path} change={f} selected={f.path === sel} onClick={() => setSel(f.path)} />
        ))}
      </div>
      <div className="bp-diff">
        {current ? <RevisionDiff root={root} path={current.path} dark={dark} {...diffSides(current, from, to)} /> : <div className="diff-placeholder">Select a file</div>}
      </div>
    </div>
  );
}

function moveSelection(e: React.KeyboardEvent, files: Change[], sel: string | null, set: (p: string) => void) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const i = files.findIndex((f) => f.path === sel);
  const next = files[Math.max(0, Math.min(files.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
  if (next) set(next.path);
}
