import { useCallback, useEffect, useMemo, useState } from "react";
import { ChangesService } from "../../../bindings/quickcommit";
import type { Changelists, Shelf, ShelvedFileView } from "../../../bindings/quickcommit/internal/changes/models";
import { useRepoChanged } from "../../api";
import { Chevron, Refresh } from "../../icons";
import { FileIcon } from "../FileTypeIcon";
import { confirm, prompt } from "../../ui/confirm";
import { showContextMenu } from "../../ui/ContextMenu";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage, usePersistentState } from "../../util";
import { refreshChanges } from "./actions";
import { ContentDiff, showPatchDialog, unshelveDialog } from "./dialogs";
import "./changes.css";

interface Props {
  root: string;
  dark: boolean;
  /** The Shelf tab is showing. */
  visible: boolean;
}

type Sel = { id: string; path?: string } | null;

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The shelf: shelved change sets, their files and diffs; unshelve and delete. */
export function ShelfView({ root, dark, visible }: Props) {
  const [shelves, setShelves] = useState<Shelf[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Sel>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<ShelvedFileView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [leftWidth, setLeftWidth] = usePersistentState("qc.shelf.leftWidth", 320);

  const reload = useCallback(async () => {
    try {
      setShelves((await ChangesService.Shelves(root)) ?? []);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [root]);

  useEffect(() => {
    if (visible) reload();
  }, [visible, reload]);
  useRepoChanged(root, () => visible && reload());

  // Keep the selection valid.
  useEffect(() => {
    if (!shelves) return;
    const s = sel && shelves.find((x) => x.id === sel.id);
    if (!s) {
      const first = shelves[0];
      setSel(first ? { id: first.id, path: first.files?.[0]?.path } : null);
    } else if (sel?.path && !s.files?.some((f) => f.path === sel.path)) {
      setSel({ id: s.id, path: s.files?.[0]?.path });
    }
  }, [shelves, sel]);

  // Load the selected file's diff.
  useEffect(() => {
    setView(null);
    setViewError(null);
    if (!sel?.path) return;
    let stale = false;
    ChangesService.ShelvedFile(root, sel.id, sel.path)
      .then((v) => !stale && setView(v))
      .catch((err) => !stale && setViewError(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, sel?.id, sel?.path]);

  const rows = useMemo(() => {
    const out: { key: string; shelf: Shelf; path?: string; status?: string }[] = [];
    for (const s of shelves ?? []) {
      out.push({ key: s.id, shelf: s });
      if (!collapsed.has(s.id)) for (const f of s.files ?? []) out.push({ key: `${s.id}/${f.path}`, shelf: s, path: f.path, status: f.status });
    }
    return out;
  }, [shelves, collapsed]);

  const current = shelves?.find((s) => s.id === sel?.id) ?? null;

  const unshelve = async (s: Shelf, paths?: string[]) => {
    let lists: Changelists | null = null;
    try {
      lists = (await ChangesService.Load(root))?.changelists ?? null;
    } catch {
      // offer the default list only
    }
    const choice = await unshelveDialog(s, lists, paths);
    if (!choice) return;
    try {
      const applied = await ChangesService.Unshelve(root, s.id, choice.paths, choice.changelist);
      notify({ kind: "success", title: "Unshelved", message: `${applied?.length ?? 0} files from “${s.name}”` });
    } catch (err) {
      notifyError("Unshelve failed", err);
    }
    reload();
    refreshChanges(root);
  };

  const remove = async (s: Shelf) => {
    const ok = await confirm({
      title: "Delete Shelved Changes",
      message: `Delete “${s.name}” from the shelf? Its changes are lost.`,
      details: (s.files ?? []).map((f) => f.path),
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await ChangesService.DeleteShelf(root, s.id);
    } catch (err) {
      notifyError("Delete failed", err);
    }
    reload();
  };

  const rename = async (s: Shelf) => {
    const name = await prompt({ title: "Rename Shelved Changes", label: "Description", initial: s.name, validate: (v) => (v.trim() ? null : "Enter a description") });
    if (name === null) return;
    try {
      await ChangesService.RenameShelf(root, s.id, name);
    } catch (err) {
      notifyError("Rename failed", err);
    }
    reload();
  };

  const patch = async (s: Shelf) => {
    try {
      const text = await ChangesService.ShelfPatch(root, s.id);
      showPatchDialog(root, text, `${s.name.replace(/[^\w.-]+/g, "_")}.patch`);
    } catch (err) {
      notifyError("Could not create the patch", err);
    }
  };

  const menu = (e: React.MouseEvent, s: Shelf, path?: string) => {
    e.preventDefault();
    setSel({ id: s.id, path });
    showContextMenu(e, [
      { label: path ? "Unshelve File…" : "Unshelve…", onClick: () => unshelve(s, path ? [path] : undefined) },
      { label: "Rename…", onClick: () => rename(s) },
      { label: "Create Patch…", onClick: () => patch(s) },
      { separator: true },
      { label: "Delete…", danger: true, onClick: () => remove(s) },
    ]);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = rows.findIndex((r) => r.shelf.id === sel?.id && r.path === sel?.path);
    const go = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (r) setSel({ id: r.shelf.id, path: r.path });
    };
    switch (e.key) {
      case "ArrowDown":
        go(i + 1);
        break;
      case "ArrowUp":
        go(i - 1);
        break;
      case "ArrowLeft":
        if (current && !sel?.path) setCollapsed((c) => new Set(c).add(current.id));
        else if (current) setSel({ id: current.id });
        break;
      case "ArrowRight":
        if (current && collapsed.has(current.id))
          setCollapsed((c) => {
            const n = new Set(c);
            n.delete(current.id);
            return n;
          });
        break;
      case "Delete":
      case "Backspace":
        if (current) remove(current);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    const move = (ev: MouseEvent) => setLeftWidth(Math.max(220, Math.min(window.innerWidth - 320, startW + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const file = current?.files?.find((f) => f.path === sel?.path);

  return (
    <div className="qc-shelf">
      <div className="qc-shelf-left" style={{ width: leftWidth }}>
        <div className="toolbar">
          <button className="icon-btn" title="Refresh" onClick={reload}>
            <Refresh />
          </button>
          <span className="sep" />
          <button disabled={!current} onClick={() => current && unshelve(current, sel?.path ? [sel.path] : undefined)} title="Apply the shelved changes to the working tree">
            Unshelve…
          </button>
          <button disabled={!current} onClick={() => current && remove(current)}>
            Delete
          </button>
        </div>
        <div className="qc-shelf-list" tabIndex={0} onKeyDown={onKeyDown} role="tree" aria-label="Shelf">
          {error && <div className="empty error-text">{error}</div>}
          {shelves && shelves.length === 0 && <div className="empty">The shelf is empty. Shelve changes from the changes tree.</div>}
          {rows.map((r) =>
            r.path === undefined ? (
              <div
                key={r.key}
                role="treeitem"
                className={`qc-shelf-row entry ${sel?.id === r.shelf.id && !sel?.path ? "selected" : ""}`}
                onMouseDown={() => setSel({ id: r.shelf.id })}
                onDoubleClick={() => unshelve(r.shelf)}
                onContextMenu={(e) => menu(e, r.shelf)}
                title={r.shelf.changelist ? `From changelist ${r.shelf.changelist}` : undefined}
              >
                <span
                  className={`chevron ${collapsed.has(r.shelf.id) ? "" : "open"}`}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setCollapsed((c) => {
                      const n = new Set(c);
                      if (n.has(r.shelf.id)) n.delete(r.shelf.id);
                      else n.add(r.shelf.id);
                      return n;
                    });
                  }}
                >
                  <Chevron />
                </span>
                <span className="name">{r.shelf.name}</span>
                <span className="muted">{fmtDate(r.shelf.date)}</span>
              </div>
            ) : (
              <div
                key={r.key}
                role="treeitem"
                className={`qc-shelf-row ${sel?.id === r.shelf.id && sel?.path === r.path ? "selected" : ""}`}
                style={{ paddingLeft: 30 }}
                onMouseDown={() => setSel({ id: r.shelf.id, path: r.path })}
                onDoubleClick={() => unshelve(r.shelf, [r.path!])}
                onContextMenu={(e) => menu(e, r.shelf, r.path)}
                title={r.path}
              >
                <span className="icon">
                  <FileIcon path={r.path!} />
                </span>
                <span className={`name st-${r.status}`}>{r.path!.slice(r.path!.lastIndexOf("/") + 1)}</span>
                {r.path!.includes("/") && <span className="hint">{r.path!.slice(0, r.path!.lastIndexOf("/"))}</span>}
              </div>
            ),
          )}
        </div>
      </div>
      <div className="splitter" onMouseDown={startResize} />
      <div className="qc-shelf-right diff">
        <header className="diff-toolbar">
          <span className="diff-title">{file && <span className="path">{file.origPath ? `${file.origPath} → ${file.path}` : file.path}</span>}</span>
        </header>
        {!sel?.path ? (
          <div className="diff-body">
            <div className="diff-placeholder">{current ? `${current.files?.length ?? 0} shelved files. Select one to see its changes.` : "Nothing selected"}</div>
          </div>
        ) : viewError ? (
          <div className="diff-body">
            <div className="diff-placeholder error">{viewError}</div>
          </div>
        ) : !view ? (
          <div className="diff-body">
            <div className="diff-placeholder">Loading…</div>
          </div>
        ) : view.diff && !view.diff.binary && !view.diff.tooLarge ? (
          <ContentDiff path={sel.path} original={view.diff.original} modified={view.diff.modified} dark={dark} />
        ) : view.diff?.binary ? (
          <div className="diff-body">
            <div className="diff-placeholder">Binary file — no text preview</div>
          </div>
        ) : (
          <div className="diff-body" style={{ overflow: "auto" }}>
            {view.error && <div className="commit-error">{view.error}</div>}
            <pre className="qc-patch-preview" style={{ height: "auto", border: "none" }}>
              {view.patch}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
