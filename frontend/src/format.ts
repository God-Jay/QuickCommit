import type { BranchInfo } from "../bindings/quickcommit/internal/git/models";

/** "~/code/app" for paths in the home directory. */
export function shortPath(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+/, "~");
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** "just now", "5 min ago", "3 days ago", or a date for anything older than a month. */
export function relativeTime(unixSeconds: number, now = Date.now()): string {
  const s = Math.max(0, Math.round(now / 1000 - unixSeconds));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(unixSeconds * 1000).toLocaleDateString();
}

export function formatDate(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  return `${d.toLocaleDateString()} ${time}`;
}

export function branchName(b: BranchInfo | null | undefined): string {
  if (!b) return "";
  if (b.detached) return `HEAD (${b.oid.slice(0, 8)})`;
  return b.head || "(no branch)";
}

export const STATE_LABEL: Record<string, string> = {
  merging: "Merging",
  rebasing: "Rebasing",
  "cherry-picking": "Cherry-picking",
  reverting: "Reverting",
  bisecting: "Bisecting",
};
