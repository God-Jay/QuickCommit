import { useEffect, useMemo, useState, type RefObject } from "react";
import { BranchService } from "../../bindings/quickcommit";
import type { TagEntry } from "../../bindings/quickcommit/internal/git/models";
import { formatDate, relativeTime } from "../format";

/** "v1.4.3", "release-2.0.10": a prefix and three numbers, nothing after them. */
const VERSION = /^(\D*)(\d+)\.(\d+)\.(\d+)$/;

interface Version {
  prefix: string;
  parts: [number, number, number];
}

function parseVersion(name: string): Version | null {
  const m = VERSION.exec(name);
  return m ? { prefix: m[1], parts: [+m[2], +m[3], +m[4]] } : null;
}

const newer = (a: Version, b: Version) => {
  for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return a.parts[i] > b.parts[i];
  return false;
};

/**
 * The latest version tag and the next patch, minor and major versions. The
 * prefix (v, release-…) is that of the most recently created version tag; the
 * latest is the highest version with it, so an older line's hotfix tag made
 * later doesn't count.
 */
function nextVersions(tags: TagEntry[]): { latest: string; next: { label: string; name: string }[] } | null {
  const versions = tags.map((t) => ({ tag: t, v: parseVersion(t.name) })).filter((x): x is { tag: TagEntry; v: Version } => x.v !== null);
  if (versions.length === 0) return null;
  const prefix = versions[0].v.prefix; // tags come newest first
  let best = versions[0];
  for (const x of versions) if (x.v.prefix === prefix && newer(x.v, best.v)) best = x;
  const [maj, min, pat] = best.v.parts;
  const existing = new Set(tags.map((t) => t.name));
  const next = [
    { label: "patch", name: `${prefix}${maj}.${min}.${pat + 1}` },
    { label: "minor", name: `${prefix}${maj}.${min + 1}.0` },
    { label: "major", name: `${prefix}${maj + 1}.0.0` },
  ].filter((n) => !existing.has(n.name));
  return { latest: best.tag.name, next };
}

const MAX_ROWS = 200;

/**
 * The repository's tags under a new tag's name field, newest first and
 * narrowed to those starting with what is typed, with the next versions after
 * the latest version tag. Clicking either puts it in the field, to edit.
 */
export function ExistingTags({ root, name, onPick, inputRef }: { root: string; name: string; onPick: (name: string) => void; inputRef?: RefObject<HTMLInputElement> }) {
  const [tags, setTags] = useState<TagEntry[] | null>(null);

  useEffect(() => {
    let stale = false;
    BranchService.List(root)
      .then((l) => !stale && setTags(l?.tags ?? []))
      .catch(() => !stale && setTags([]));
    return () => {
      stale = true;
    };
  }, [root]);

  const versions = useMemo(() => (tags ? nextVersions(tags) : null), [tags]);
  const typed = name.trim().toLowerCase();
  const shown = useMemo(() => (tags ?? []).filter((t) => t.name.toLowerCase().startsWith(typed)), [tags, typed]);

  if (!tags || tags.length === 0) return null;

  const pick = (n: string) => {
    onPick(n);
    // Back to the field with the caret at the end, ready to change the number.
    requestAnimationFrame(() => {
      const el = inputRef?.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(n.length, n.length);
    });
  };

  return (
    <div className="qc-tags">
      {versions && versions.next.length > 0 && (
        <div className="qc-tags-next small">
          <span className="muted">Next after {versions.latest}:</span>
          {versions.next.map((n) => (
            <button key={n.name} type="button" className={`qc-tag-chip ${n.name === name.trim() ? "on" : ""}`} title={`Use ${n.name} (${n.label})`} onClick={() => pick(n.name)}>
              {n.name}
            </button>
          ))}
        </div>
      )}
      <div className="qc-tags-head small muted">
        {typed ? `${shown.length} of ${tags.length} tags start with '${name.trim()}'` : `Existing tags (${tags.length}), newest first`}
      </div>
      <div className="qc-tags-list" role="listbox" aria-label="Existing tags">
        {shown.length === 0 ? (
          <div className="qc-tags-empty small muted">No tag starts with '{name.trim()}'</div>
        ) : (
          shown.slice(0, MAX_ROWS).map((t) => (
            <button
              key={t.name}
              type="button"
              role="option"
              aria-selected={t.name === name.trim()}
              className={`qc-tag-row ${t.name === name.trim() ? "on" : ""}`}
              title={`${t.name} on ${t.hash.slice(0, 8)}, ${formatDate(t.time)}. Click to edit it into a new name.`}
              onClick={() => pick(t.name)}
            >
              <span className="qc-tag-name">{t.name}</span>
              <span className="qc-tag-subject muted">{t.subject}</span>
              <span className="qc-tag-time muted">{relativeTime(t.time)}</span>
            </button>
          ))
        )}
        {shown.length > MAX_ROWS && <div className="qc-tags-empty small muted">…and {shown.length - MAX_ROWS} more; type to narrow them down</div>}
      </div>
    </div>
  );
}
