import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChangesService, GitService } from "../../bindings/quickcommit";
import type { Changelists } from "../../bindings/quickcommit/internal/changes/models";
import { Status, type BranchInfo, type Change, type CommitResult, type FileHunks, type FileSelection, type Identity } from "../../bindings/quickcommit/internal/git/models";
import { useRepoChanged } from "../api";
import { hasAction, runAction } from "../actions";
import { hotkeyLabel, useHotkey } from "../hotkeys";
import { ChangesTree } from "./ChangesTree";
import { DiffView, type DiffViewHandle } from "./DiffView";
import { CollapseAll, ExpandAll, Filter, FolderTree, Plus, Refresh } from "../icons";
import { allContainerIds, buildTree, checkedByDefault, dirPath, isCheckable, isRootId, nodeChanges, visibleRows, type Grouping, type Row, type TreeNode } from "../tree";
import { confirm } from "../ui/confirm";
import { showContextMenu, type MenuItem } from "../ui/ContextMenu";
import { notifyError } from "../ui/toast";
import { errorMessage, isMac, usePersistentState } from "../util";
import { refreshChanges, registerWorkspace, rollbackPaths, rollbackSelection, shelvePaths } from "./changes/actions";
import { changelistDialog, moveDialog, showDiffDialog, showPatchDialog } from "./changes/dialogs";
import { toFileSelection, type Inclusion, type PartialSel } from "./changes/selection";
import { ShelfView } from "./changes/ShelfView";
import { openInTerminal, terminalLabel } from "./files/dialogs";
import { changedSince, formatSince, showTimeFilterMenu, useSince } from "./changes/timeFilter";
import "./changes/changes.css";

const SUBJECT_LIMIT = 72;

interface Props {
  root: string;
  /**
   * "dialog": the modal commit window; Cancel and a successful commit close it.
   * "tool": the Commit tool window inside a project tab; it stays open.
   */
  mode: "dialog" | "tool";
  /** Only the active tab reacts to keyboard shortcuts. */
  active: boolean;
  dark: boolean;
  /** Dialog mode: close the window. */
  onClose?: () => void;
  onCommitted?: (res: CommitResult) => void;
}

const History = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 5v3.2l2 1.3" />
  </svg>
);

/** Changes tree, diff preview and commit message: the core of both commit UIs. */
export function CommitWorkspace({ root, mode, active, dark, onClose, onCommitted }: Props) {
  const [changes, setChanges] = useState<Change[]>([]);
  const [lists, setLists] = useState<Changelists | null>(null);
  const [branch, setBranch] = useState<BranchInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  /** Files with only some hunks or lines included (they are also in `checked`). */
  const [partial, setPartial] = useState<Map<string, PartialSel>>(new Map());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [grouping, setGrouping] = usePersistentState<Grouping>("qc.grouping", "directory");
  const [leftWidth, setLeftWidth] = usePersistentState(`qc.leftWidth.${mode}`, 420);
  const [tab, setTab] = useState<"changes" | "shelf">("changes");
  /** Time filter, shared with the Project view: only files changed on disk since then are shown, and only those can be committed. */
  const [since, setSince] = useSince(root);

  const draftKey = `qc.draft:${root}`;
  const [message, setMessage] = useState(() => localStorage.getItem(draftKey) ?? "");
  const [amend, setAmend] = useState(false);
  const [signOff, setSignOff] = usePersistentState("qc.commit.signOff", false);
  const [author, setAuthor] = useState("");
  const [showAuthor, setShowAuthor] = useState(false);
  // Who git commits as (user.name, user.email); re-read with the changes, as the config may change outside.
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [pushArmed, setPushArmed] = useState(false);
  const amendPrefill = useRef<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const knownPaths = useRef<Set<string>>(new Set());
  const hunksCache = useRef<Map<string, FileHunks>>(new Map());
  const partialRef = useRef(partial);
  partialRef.current = partial;
  const diffRef = useRef<DiffViewHandle>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(false);
  const again = useRef(false);

  // ---- loading -----------------------------------------------------------

  const dropPartial = useCallback((paths: string[], reason?: string) => {
    if (paths.length === 0) return;
    setPartial((prev) => {
      if (!paths.some((p) => prev.has(p))) return prev;
      const next = new Map(prev);
      paths.forEach((p) => next.delete(p));
      return next;
    });
    if (reason) setNotice(reason);
  }, []);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    GitService.CommitIdentity(root)
      .then(setIdentity)
      .catch(() => setIdentity(null));
    try {
      const lc = await ChangesService.Load(root);
      const snap = lc?.snapshot;
      if (!snap) return;
      const list = snap.changes ?? [];
      const cl = lc.changelists ?? null;
      setChanges(list);
      setLists(cl);
      setBranch(snap.branch);
      const activeFiles = new Set(cl?.lists?.find((l) => l.id === cl.active)?.files ?? []);
      // Keep the user's choices; new tracked changes in the active changelist start checked, others don't.
      // Snapshot the known paths now: the updater below runs later, after the ref is replaced.
      const known = knownPaths.current;
      setChecked((prev) => {
        const next = new Set<string>();
        for (const c of list) {
          if (!isCheckable(c)) continue;
          const isNew = !known.has(c.path);
          const byDefault = checkedByDefault(c) && (!cl || activeFiles.has(c.path));
          if (isNew ? byDefault : prev.has(c.path)) next.add(c.path);
        }
        return next;
      });
      knownPaths.current = new Set(list.map((c) => c.path));

      // Partial selections survive only while their file's diff is unchanged.
      const byPath = new Map(list.map((c) => [c.path, c]));
      const gone = [...partialRef.current.keys()].filter((p) => !byPath.has(p) || !isCheckable(byPath.get(p)!));
      dropPartial(gone);
      for (const [path, sel] of partialRef.current) {
        const c = byPath.get(path);
        if (!c || gone.includes(path)) continue;
        ChangesService.FileHunks(root, c)
          .then((res) => {
            if (res?.hunks) hunksCache.current.set(path, res.hunks);
            if (res?.hunks && res.hunks.hash !== sel.hash && partialRef.current.get(path) === sel) {
              dropPartial([path], `${path} changed on disk; its line selection was reset to the whole file.`);
            }
          })
          .catch(() => {});
      }

      setVersion((v) => v + 1);
      setLoadError(null);
      setLoaded(true);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        setTimeout(() => refreshRef.current(), 0);
      }
    }
  }, [root, dropPartial]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    refresh();
    if (mode === "dialog") messageRef.current?.focus();
  }, [refresh, mode]);

  useRepoChanged(root, refresh);

  useEffect(() => {
    const onFocus = () => !committing && refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [committing, refresh]);

  // ---- tree --------------------------------------------------------------

  const shown = useMemo(() => changedSince(changes, since), [changes, since]);
  const hiddenCount = changes.length - shown.length;
  const roots = useMemo(() => buildTree(shown, grouping, lists?.lists, lists?.active), [shown, grouping, lists]);
  const rows = useMemo(() => visibleRows(roots, collapsed), [roots, collapsed]);
  const allRows = useMemo(() => visibleRows(roots, new Set()), [roots]);
  const partialPaths = useMemo(() => new Set(partial.keys()), [partial]);

  // Select the first file when nothing (or something gone) is selected.
  useEffect(() => {
    if (!loaded) return;
    if (selectedId && rows.some((r) => r.node.id === selectedId)) return;
    const firstFile = rows.find((r) => r.node.kind === "file");
    setSelectedId(firstFile?.node.id ?? rows[0]?.node.id ?? null);
  }, [rows, selectedId, loaded]);

  const selectedRow = useMemo(() => rows.find((r) => r.node.id === selectedId) ?? null, [rows, selectedId]);
  const selectedChange = selectedRow?.node.change ?? null;

  const toggleCheck = useCallback(
    (paths: string[], check: boolean) => {
      dropPartial(paths);
      setChecked((prev) => {
        const next = new Set(prev);
        for (const p of paths) {
          if (check) next.add(p);
          else next.delete(p);
        }
        return next;
      });
    },
    [dropPartial],
  );

  const toggleCollapse = useCallback((id: string, collapse?: boolean) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      const shouldCollapse = collapse ?? !prev.has(id);
      if (shouldCollapse) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Only what the tree shows: files hidden by the time filter are never committed, even if checked before.
  const checkablePaths = useMemo(() => shown.filter(isCheckable).map((c) => c.path), [shown]);
  const selectedCount = checkablePaths.filter((p) => checked.has(p)).length;
  const partialCount = checkablePaths.filter((p) => partial.has(p)).length;
  const hasHead = !!branch?.oid;
  /** The checked files by what the commit does to them; unversioned ones are added by it. */
  const checkedKinds = useMemo(() => {
    const n = { added: 0, modified: 0, renamed: 0, deleted: 0 };
    for (const c of shown) {
      if (!isCheckable(c) || !checked.has(c.path)) continue;
      if (c.status === Status.StatusAdded || c.status === Status.StatusUntracked) n.added++;
      else if (c.status === Status.StatusRenamed) n.renamed++;
      else if (c.status === Status.StatusDeleted) n.deleted++;
      else n.modified++;
    }
    return (Object.keys(n) as (keyof typeof n)[]).filter((k) => n[k] > 0).map((k) => ({ kind: k, count: n[k] }));
  }, [shown, checked]);

  // ---- hunk and line selection --------------------------------------------

  const inclusion: Inclusion | undefined =
    selectedChange && isCheckable(selectedChange) ? (partial.get(selectedChange.path) ?? (checked.has(selectedChange.path) ? "all" : "none")) : undefined;

  const onInclusionChange = useCallback((path: string, fh: FileHunks, inc: Inclusion) => {
    hunksCache.current.set(path, fh);
    setPartial((prev) => {
      const next = new Map(prev);
      if (typeof inc === "object") next.set(path, inc);
      else next.delete(path);
      return next;
    });
    setChecked((prev) => {
      const next = new Set(prev);
      if (inc === "none") next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const onHunksLoaded = useCallback(
    (path: string, fh: FileHunks) => {
      hunksCache.current.set(path, fh);
      const sel = partialRef.current.get(path);
      if (sel && sel.hash !== fh.hash) dropPartial([path], `${path} changed on disk; its line selection was reset to the whole file.`);
    },
    [dropPartial],
  );

  const onRollbackPart = useCallback((path: string, sel: FileSelection, what: string) => rollbackSelection(root, sel, what), [root]);
  // The file's diff changes, so its line selection can't carry over: a partly included file is left out
  // rather than widened to the whole file.
  const onShelvePart = useCallback(
    (path: string, sel: FileSelection) =>
      shelvePaths(root, [], { partial: [sel], onShelved: () => partialRef.current.has(path) && toggleCheck([path], false) }),
    [root, toggleCheck],
  );

  /** Selects a row, expanding the folders above it. */
  const revealRow = useCallback(
    (target: Row) => {
      const parents = new Map(allRows.map((r) => [r.node.id, r.parentId]));
      setCollapsed((prev) => {
        const next = new Set(prev);
        for (let p = target.parentId; p; p = parents.get(p) ?? null) next.delete(p);
        return next;
      });
      setSelectedId(target.node.id);
    },
    [allRows],
  );

  // F7 on the last change of a file goes to the next file (expanding folders on the way).
  const adjacentRow = useCallback(
    (dir: "next" | "previous") => {
      const files = allRows.filter((r) => r.node.kind === "file");
      const i = files.findIndex((r) => r.node.id === selectedId);
      const j = dir === "next" ? i + 1 : i < 0 ? files.length - 1 : i - 1;
      return files[j] ?? null;
    },
    [allRows, selectedId],
  );
  const adjacentFile = useCallback((dir: "next" | "previous") => adjacentRow(dir)?.node.name ?? null, [adjacentRow]);
  const onNavigateFile = useCallback(
    (dir: "next" | "previous") => {
      const target = adjacentRow(dir);
      if (!target) return false;
      revealRow(target);
      return true;
    },
    [adjacentRow, revealRow],
  );

  // ---- message & commit --------------------------------------------------

  useEffect(() => {
    if (message && message !== amendPrefill.current) localStorage.setItem(draftKey, message);
    else localStorage.removeItem(draftKey);
  }, [draftKey, message]);

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    setCommitError(null);
    if (on && message.trim() === "") {
      try {
        const last = await GitService.LastCommitMessage(root);
        amendPrefill.current = last;
        setMessage(last);
      } catch (err) {
        setCommitError(errorMessage(err));
      }
    } else if (!on && message === amendPrefill.current) {
      setMessage("");
      amendPrefill.current = null;
    }
  };

  const canCommit = !committing && message.trim() !== "" && (selectedCount > 0 || amend);

  /** The checked files and line selections, as the backend wants them. */
  const commitSelection = useCallback(() => {
    const all = checkablePaths.filter((p) => checked.has(p));
    const partialSel = all.filter((p) => partial.has(p)).map((p) => toFileSelection(p, partial.get(p)!, hunksCache.current.get(p)));
    return { all, paths: all.filter((p) => !partial.has(p)), partial: partialSel };
  }, [checkablePaths, checked, partial]);

  const commit = useCallback(
    async (push: boolean) => {
      if (committing) return;
      if (!canCommit) {
        if (push) {
          setPushArmed(true);
          setNotice("Commit and Push: select changes and write a message, then commit; the push dialog opens afterwards.");
        }
        messageRef.current?.focus();
        return;
      }
      const thenPush = push || pushArmed;
      const sel = commitSelection();
      setCommitting(true);
      setCommitError(null);
      setNotice(null);
      try {
        const res = await GitService.Commit(root, {
          message,
          paths: sel.paths,
          amend,
          author: showAuthor ? author.trim() : "",
          signOff,
          partial: sel.partial,
        });
        localStorage.removeItem(draftKey);
        dropPartial(sel.all);
        setPushArmed(false);
        if (res) onCommitted?.(res);
        const summary = res ? `Committed ${res.hash.slice(0, 8)}: ${res.subject}${res.warning ? ` (${res.warning})` : ""}` : "Committed";
        if (thenPush) {
          if (hasAction("push.open")) {
            const p = runAction("push.open", root);
            if (mode === "dialog") {
              await p;
              onClose?.();
              return;
            }
          } else if (mode === "dialog") {
            setMessage("");
            setAmend(false);
            setNotice(`${summary}. Push is not available in this window; push from the project window.`);
            return;
          } else {
            runAction("push.open", root);
          }
        }
        if (mode === "dialog") {
          onClose?.();
          return;
        }
        setMessage("");
        setAmend(false);
        amendPrefill.current = null;
        setNotice(summary);
      } catch (err) {
        setCommitError(errorMessage(err));
      } finally {
        setCommitting(false);
        refresh();
      }
    },
    [committing, canCommit, pushArmed, commitSelection, root, message, amend, showAuthor, author, signOff, draftKey, dropPartial, mode, onClose, onCommitted, refresh],
  );
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const createPatchFrom = async (paths: string[], partialSel: FileSelection[] = []) => {
    if (paths.length === 0 && partialSel.length === 0) return;
    try {
      const patch = await ChangesService.CreatePatch(root, paths, partialSel);
      showPatchDialog(root, patch);
    } catch (err) {
      notifyError("Could not create the patch", err);
    }
  };

  const showMessageHistory = async (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    try {
      const msgs = (await ChangesService.CommitMessages(root)) ?? [];
      showContextMenu(
        { clientX: r.left, clientY: r.bottom + 2 },
        msgs.length === 0
          ? [{ label: "No recent messages", disabled: true }]
          : msgs.slice(0, 25).map((m) => {
              const first = m.split("\n", 1)[0];
              return { label: first.length > 72 ? first.slice(0, 71) + "…" : first, onClick: () => setMessage(m) };
            }),
      );
    } catch (err) {
      notifyError("Could not load recent messages", err);
    }
  };

  const showCommitMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showContextMenu({ clientX: r.left, clientY: r.bottom + 2 }, [
      { label: amend ? "Amend Commit" : "Commit", shortcut: `${isMac ? "⌘" : "Ctrl+"}Enter`, disabled: !canCommit, onClick: () => commit(false) },
      { label: amend ? "Amend Commit and Push…" : "Commit and Push…", shortcut: hotkeyLabel("alt+mod+k"), disabled: committing, onClick: () => commit(true) },
      { separator: true },
      {
        label: "Create Patch…",
        disabled: selectedCount === 0,
        onClick: () => {
          const s = commitSelection();
          createPatchFrom(s.paths, s.partial);
        },
      },
      {
        label: "Shelve Checked Changes…",
        disabled: selectedCount === 0 || committing,
        onClick: () => {
          const s = commitSelection();
          shelvePaths(root, s.paths, { partial: s.partial, onShelved: () => toggleCheck(s.all, false) });
        },
      },
    ]);
  };

  // ---- tree actions ------------------------------------------------------

  const listOf = (path: string) => lists?.lists?.find((l) => l.files?.includes(path))?.id;

  const actionable = (node: TreeNode) => nodeChanges(node).filter((c) => c.status !== Status.StatusConflict);

  const moveToList = async (paths: string[], current?: string) => {
    if (!lists || paths.length === 0) return;
    const target = await moveDialog(lists, paths.length, current);
    if (!target) return;
    try {
      const next = "id" in target ? await ChangesService.MoveToChangelist(root, paths, target.id) : await ChangesService.CreateChangelist(root, target.create.name, target.create.comment, target.create.active, paths);
      if (next) setLists(next);
    } catch (err) {
      notifyError("Could not move the files", err);
    }
  };

  const newChangelist = async () => {
    if (!lists) return;
    const f = await changelistDialog({ title: "New Changelist", lists: lists.lists ?? [], confirmLabel: "Create" });
    if (!f) return;
    try {
      const next = await ChangesService.CreateChangelist(root, f.name, f.comment, f.active, []);
      if (next) setLists(next);
    } catch (err) {
      notifyError("Could not create the changelist", err);
    }
  };

  const editChangelist = async (node: TreeNode) => {
    const l = lists?.lists?.find((x) => x.id === node.listId);
    if (!lists || !l) return;
    const f = await changelistDialog({ title: "Edit Changelist", lists: lists.lists ?? [], editingId: l.id, initial: { name: l.name, comment: l.comment ?? "", active: l.id === lists.active } });
    if (!f) return;
    try {
      let next = await ChangesService.RenameChangelist(root, l.id, f.name, f.comment);
      if (f.active && l.id !== lists.active) next = await ChangesService.SetActiveChangelist(root, l.id);
      if (next) setLists(next);
    } catch (err) {
      notifyError("Could not change the changelist", err);
    }
  };

  const deleteChangelist = async (node: TreeNode) => {
    const l = lists?.lists?.find((x) => x.id === node.listId);
    if (!lists || !l) return;
    const n = l.files?.length ?? 0;
    const ok = await confirm({
      title: "Delete Changelist",
      message: `Delete the changelist “${l.name}”?${n > 0 ? ` Its ${n === 1 ? "file moves" : `${n} files move`} to the ${l.id === lists.active ? "default" : "active"} changelist; nothing on disk changes.` : ""}`,
      details: l.files ?? [],
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      const next = await ChangesService.DeleteChangelist(root, l.id);
      if (next) setLists(next);
    } catch (err) {
      notifyError("Could not delete the changelist", err);
    }
  };

  const setActiveList = async (id: string) => {
    try {
      const next = await ChangesService.SetActiveChangelist(root, id);
      if (next) setLists(next);
    } catch (err) {
      notifyError("Could not change the active changelist", err);
    }
  };

  const addToVcs = async (paths: string[]) => {
    try {
      await ChangesService.AddToVCS(root, paths);
      refreshChanges(root);
    } catch (err) {
      notifyError("Add to VCS failed", err);
    }
  };

  const ignore = async (patterns: string[]) => {
    const ok = await confirm({ title: "Ignore", message: "Add these entries to the .gitignore at the repository root?", details: patterns.map((p) => `/${p}`), confirmLabel: "Ignore" });
    if (!ok) return;
    try {
      await ChangesService.Ignore(root, patterns);
      refreshChanges(root);
    } catch (err) {
      notifyError("Ignore failed", err);
    }
  };

  const deleteFiles = async (list: Change[]) => {
    const present = list.filter((c) => c.status !== Status.StatusDeleted);
    if (present.length === 0) return;
    const ok = await confirm({
      title: "Delete Files",
      message: `Delete ${present.length === 1 ? "this file" : `${present.length} files`} from disk? Unversioned files are gone for good; versioned ones show up as deleted.`,
      details: present.map((c) => c.path),
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await ChangesService.DeleteFiles(
        root,
        present.map((c) => c.path),
      );
    } catch (err) {
      notifyError("Delete failed", err);
    }
    refreshChanges(root);
  };

  // The diff window steps through the files in tree order; the tree's selection follows it.
  const allRowsRef = useRef(allRows);
  allRowsRef.current = allRows;
  const revealRef = useRef(revealRow);
  revealRef.current = revealRow;
  const openDiff = (row: Row | null) => {
    if (!row?.node.change) return;
    const files = allRows.flatMap((r) => (r.node.kind === "file" && r.node.change ? [r.node.change] : []));
    showDiffDialog(root, row.node.change, dark, {
      files,
      onSelect: (c) => {
        const target = allRowsRef.current.find((r) => r.node.kind === "file" && r.node.change?.path === c.path);
        if (target) revealRef.current(target);
      },
    });
  };

  const openMenu = (row: Row, e: React.MouseEvent) => {
    const node = row.node;
    const list = actionable(node);
    const paths = list.map((c) => c.path);
    const untracked = list.filter((c) => c.status === Status.StatusUntracked);
    const change = node.change;
    const isList = node.kind === "root" && !!node.listId;
    const fromList = isList ? node.listId : change ? listOf(change.path) : undefined;
    const ignorePatterns =
      node.kind === "dir" && untracked.length === list.length && list.length > 0 ? [dirPath(node) + "/"] : untracked.map((c) => c.path);
    const items: (MenuItem | false)[] = [
      !!change && { label: "Show Diff", shortcut: hotkeyLabel("mod+d"), onClick: () => openDiff(row) },
      { label: "Rollback…", shortcut: hotkeyLabel("alt+mod+z"), disabled: paths.length === 0, onClick: () => rollbackPaths(root, paths) },
      untracked.length > 0 && { label: "Add to VCS", onClick: () => addToVcs(untracked.map((c) => c.path)) },
      untracked.length > 0 && { label: "Ignore…", onClick: () => ignore(ignorePatterns) },
      { label: "Delete…", danger: true, disabled: list.every((c) => c.status === Status.StatusDeleted), onClick: () => deleteFiles(list) },
      { separator: true },
      !!lists && { label: "Move to Another Changelist…", shortcut: "F6", disabled: paths.length === 0, onClick: () => moveToList(paths, fromList) },
      {
        label: "Shelve Changes…",
        disabled: paths.length === 0,
        onClick: () => shelvePaths(root, paths, { name: isList ? node.name : undefined, changelist: lists?.lists?.find((l) => l.id === fromList)?.name }),
      },
      { label: "Create Patch…", disabled: paths.length === 0, onClick: () => createPatchFrom(paths) },
      (!!change || (node.kind === "dir" && mode === "tool")) && { separator: true },
      !!change && { label: "Show History", onClick: () => runAction("history.file", root, change.path) },
      !!change && change.status !== Status.StatusDeleted && { label: "Jump to Source", shortcut: "F4", onClick: () => runAction("file.open", root, change.path) },
      // Only in the main window, which has the Terminal. A deleted file opens the nearest folder above it still on disk.
      mode === "tool" && (!!change || node.kind === "dir") && { label: terminalLabel, onClick: () => openInTerminal(root, change ? change.path : dirPath(node)) },
      !!lists && { separator: true },
      isList && { label: "Set Active Changelist", disabled: !!node.active, onClick: () => setActiveList(node.listId!) },
      !!lists && { label: "New Changelist…", onClick: newChangelist },
      isList && { label: "Edit Changelist…", onClick: () => editChangelist(node) },
      isList && { label: "Delete Changelist…", disabled: node.listId === "default", onClick: () => deleteChangelist(node) },
    ];
    showContextMenu(e, items);
  };

  const selectedActionable = () => (selectedRow ? actionable(selectedRow.node) : []);

  const changesShortcuts = active && tab === "changes";
  useHotkey("alt+mod+z", () => {
    const paths = selectedActionable().map((c) => c.path);
    if (paths.length > 0) rollbackPaths(root, paths);
  }, changesShortcuts);
  useHotkey("f6", () => {
    const paths = selectedActionable().map((c) => c.path);
    const node = selectedRow?.node;
    const from = node?.kind === "root" ? node.listId : node?.change ? listOf(node.change.path) : undefined;
    if (paths.length > 0) moveToList(paths, from || undefined);
  }, changesShortcuts && !!lists);
  useHotkey("mod+d", () => openDiff(selectedRow), changesShortcuts);
  useHotkey("f4", () => selectedChange && selectedChange.status !== Status.StatusDeleted && runAction("file.open", root, selectedChange.path), changesShortcuts);
  useHotkey("alt+mod+k", () => commitRef.current(true), active);

  // ---- shortcuts ---------------------------------------------------------

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".dialog-backdrop")) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (mod && e.key === "Enter" && !e.altKey && !e.shiftKey && tab === "changes") {
        e.preventDefault();
        commitRef.current(false);
      } else if (e.key === "Escape" && mode === "dialog") {
        // Let Monaco close its own widgets (find, etc.) first.
        if (e.defaultPrevented || (e.target as HTMLElement)?.closest?.(".monaco-editor")) return;
        e.preventDefault();
        onClose?.();
      } else if (e.key === "F7" && tab === "changes") {
        e.preventDefault();
        diffRef.current?.goToDiff(e.shiftKey ? "previous" : "next");
      } else if ((mod && e.key.toLowerCase() === "r") || e.key === "F5") {
        e.preventDefault();
        refresh();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, mode, onClose, refresh, tab]);

  // ---- action bus --------------------------------------------------------

  useEffect(
    () =>
      registerWorkspace({
        root,
        mode,
        refresh: () => refreshRef.current(),
        commitAndPush: () => {
          setTab("changes");
          commitRef.current(true);
        },
        showShelf: mode === "tool" ? () => setTab("shelf") : undefined,
      }),
    [root, mode],
  );

  // ---- splitter ----------------------------------------------------------

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    const move = (ev: MouseEvent) => setLeftWidth(Math.max(260, Math.min(window.innerWidth - 320, startW + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // ---- render ------------------------------------------------------------

  const subject = message.split("\n", 1)[0];
  const subjectTooLong = subject.length > SUBJECT_LIMIT;
  const branchLabel = branch ? (branch.detached ? `detached at ${branch.oid.slice(0, 8)}` : branch.head) : "";
  const commitLabel = committing ? "Committing…" : `${amend ? "Amend Commit" : "Commit"}${pushArmed ? " and Push…" : ""}`;
  const selectionText = `${selectedCount} of ${checkablePaths.length} ${mode === "dialog" ? (checkablePaths.length === 1 ? "file " : "files ") : ""}selected${partialCount > 0 ? ` (${partialCount} partially)` : ""}`;

  const kindsSummary = checkedKinds.length > 0 && (
    <span className="qc-checked-kinds">
      {checkedKinds.map((k) => (
        <span key={k.kind} className={`st-${k.kind}`}>
          {k.count} {k.kind}
        </span>
      ))}
    </span>
  );

  const commitButton = (
    <span className="qc-split">
      <button className="primary" onClick={() => commit(false)} disabled={!canCommit} title={`${isMac ? "⌘" : "Ctrl+"}Enter`}>
        {commitLabel}
      </button>
      <button className="primary qc-split-arrow" onClick={showCommitMenu} disabled={committing} title="More commit actions" aria-label="More commit actions">
        ▾
      </button>
    </span>
  );

  return (
    <div className={`commit-workspace mode-${mode}`}>
      {mode === "tool" && (
        <div className="qc-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "changes"} className={`qc-tab ${tab === "changes" ? "active" : ""}`} onClick={() => setTab("changes")}>
            Local Changes
          </button>
          <button role="tab" aria-selected={tab === "shelf"} className={`qc-tab ${tab === "shelf" ? "active" : ""}`} onClick={() => setTab("shelf")}>
            Shelf
          </button>
        </div>
      )}

      {mode === "tool" && tab === "shelf" && (
        <div className="qc-pane">
          <ShelfView root={root} dark={dark} visible={active} />
        </div>
      )}

      <div className="qc-pane" hidden={tab !== "changes"}>
        <div className="main">
          <div className="left" style={{ width: leftWidth }}>
            <div className="toolbar">
              <button className="icon-btn" title={`Refresh (${isMac ? "⌘R" : "Ctrl+R"})`} onClick={refresh}>
                <Refresh />
              </button>
              <button className="icon-btn" title={`Rollback (${hotkeyLabel("alt+mod+z")})`} disabled={selectedActionable().length === 0} onClick={() => rollbackPaths(root, selectedActionable().map((c) => c.path))}>
                <RollbackIcon />
              </button>
              {lists && (
                <button className="icon-btn" title="New Changelist…" onClick={newChangelist}>
                  <Plus />
                </button>
              )}
              <button
                className="icon-btn"
                title="Shelve Changes…"
                disabled={selectedActionable().length === 0}
                onClick={() => {
                  const node = selectedRow?.node;
                  const isList = node?.kind === "root" && !!node.listId;
                  shelvePaths(root, selectedActionable().map((c) => c.path), { name: isList ? node!.name : undefined });
                }}
              >
                <ShelveIcon />
              </button>
              <span className="sep" />
              <button
                className={`icon-btn ${grouping === "directory" ? "active" : ""}`}
                title="Group by directory"
                onClick={() => setGrouping(grouping === "directory" ? "flat" : "directory")}
              >
                <FolderTree />
              </button>
              <span className="sep" />
              <button className="icon-btn" title="Expand all" onClick={() => setCollapsed(new Set())}>
                <ExpandAll />
              </button>
              <button className="icon-btn" title="Collapse all" onClick={() => setCollapsed(new Set(allContainerIds(roots).filter((id) => !isRootId(id))))}>
                <CollapseAll />
              </button>
              <span className="sep" />
              <button
                className={`icon-btn ${since !== null ? "active" : ""}`}
                title={since !== null ? `Showing files changed since ${formatSince(since)}` : "Show only files changed since…"}
                aria-pressed={since !== null}
                onClick={(e) => showTimeFilterMenu(e.currentTarget, since, setSince)}
              >
                <Filter />
              </button>
            </div>
            {since !== null && (
              <div className="qc-time-filter" role="status">
                <span>
                  Changed since <strong>{formatSince(since)}</strong>
                  {hiddenCount > 0 && <span className="muted"> · {hiddenCount} older {hiddenCount === 1 ? "file" : "files"} hidden</span>}
                </span>
                <span className="spacer" />
                <button className="link" onClick={(e) => showTimeFilterMenu(e.currentTarget, since, setSince)}>
                  Change
                </button>
                <button className="link qc-show-all" onClick={() => setSince(null)}>
                  Show All
                </button>
              </div>
            )}

            <div className="tree-wrap">
              {loadError ? (
                <div className="empty error-text">{loadError}</div>
              ) : loaded && changes.length === 0 && (lists?.lists?.length ?? 0) <= 1 ? (
                <div className="empty">No changes</div>
              ) : loaded && since !== null && shown.length === 0 ? (
                <div className="empty">No files changed since {formatSince(since)}</div>
              ) : (
                <ChangesTree
                  rows={rows}
                  checked={checked}
                  partial={partialPaths}
                  selectedId={selectedId}
                  collapsed={collapsed}
                  onSelect={setSelectedId}
                  onToggleCheck={toggleCheck}
                  onToggleCollapse={toggleCollapse}
                  onContextMenu={openMenu}
                  onOpen={openDiff}
                  onDropOnList={
                    lists
                      ? async (id, paths) => {
                          try {
                            const next = await ChangesService.MoveToChangelist(root, paths, id);
                            if (next) setLists(next);
                          } catch (err) {
                            notifyError("Could not move the files", err);
                          }
                        }
                      : undefined
                  }
                />
              )}
            </div>

            <div className="message-area">
              <div className="message-header">
                <span className="qc-message-tools">
                  <label className="toggle">
                    <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} disabled={!hasHead} />
                    Amend
                  </label>
                  <label className="toggle" title="Add a Signed-off-by trailer (git commit -s)">
                    <input type="checkbox" checked={signOff} onChange={(e) => setSignOff(e.target.checked)} />
                    Sign-off
                  </label>
                  <button className={`link ${showAuthor ? "active" : ""}`} onClick={() => setShowAuthor(!showAuthor)} title="Commit as another author (--author)">
                    Author…
                  </button>
                  <button className="icon-btn" title="Recent commit messages" onClick={showMessageHistory}>
                    <History />
                  </button>
                </span>
                {identity && <IdentityLabel identity={identity} />}
                <span className={`subject-len ${subjectTooLong ? "warn" : ""}`} title={`Keep the first line under ${SUBJECT_LIMIT} characters`}>
                  {subject.length > 0 && `${subject.length}`}
                </span>
              </div>
              {showAuthor && (
                <div className="qc-author">
                  <input value={author} placeholder="Name <email@example.com>" onChange={(e) => setAuthor(e.target.value)} spellCheck={false} aria-label="Author" />
                  <button className="icon-btn" title="Use the configured author" onClick={() => (setAuthor(""), setShowAuthor(false))}>
                    ✕
                  </button>
                </div>
              )}
              <textarea
                ref={messageRef}
                className="message"
                placeholder="Commit Message"
                value={message}
                spellCheck
                onChange={(e) => setMessage(e.target.value)}
              />
              {mode === "tool" && (
                <div className="tool-commit-bar">
                  <span className="selection">{selectionText}</span>
                  {kindsSummary}
                  <span className="spacer" />
                  {commitButton}
                </div>
              )}
            </div>
          </div>

          <div className="splitter" onMouseDown={startResize} />

          <DiffView
            ref={diffRef}
            root={root}
            change={selectedChange}
            version={version}
            dark={dark}
            inclusion={inclusion}
            onInclusionChange={onInclusionChange}
            onHunksLoaded={onHunksLoaded}
            onRollback={onRollbackPart}
            onShelve={onShelvePart}
            onNavigateFile={onNavigateFile}
            adjacentFile={adjacentFile}
          />
        </div>

        {commitError && (
          <div className="commit-error" role="alert">
            <pre>{commitError}</pre>
            <button className="icon-btn" title="Dismiss" onClick={() => setCommitError(null)}>
              ✕
            </button>
          </div>
        )}
        {notice && !commitError && (
          <div className="commit-notice" role="status">
            <span>{notice}</span>
            <button className="icon-btn" title="Dismiss" onClick={() => setNotice(null)}>
              ✕
            </button>
          </div>
        )}

        {mode === "dialog" && (
          <footer className="bottom-bar">
            <span className="repo-info" title={root}>
              <strong>{root.slice(root.lastIndexOf("/") + 1)}</strong>
              {branchLabel && <span className="branch">{branchLabel}</span>}
            </span>
            <span className="selection">{selectionText}</span>
            {kindsSummary}
            <span className="spacer" />
            <button onClick={onClose} disabled={committing}>
              Cancel
            </button>
            {commitButton}
          </footer>
        )}
      </div>
    </div>
  );
}

const RollbackIcon = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5.5 3.5L2.5 6.5l3 3" />
    <path d="M3 6.5h6.5a4 4 0 010 8H7" />
  </svg>
);

const ShelveIcon = () => (
  <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 10.5h12v3H2z" />
    <path d="M8 2.5v6" />
    <path d="M5.5 6l2.5 2.5L10.5 6" />
  </svg>
);

/** The configured commit author, or which of user.name and user.email is missing. */
function IdentityLabel({ identity: { name, email } }: { identity: Identity }) {
  const missing = [!name && "user.name", !email && "user.email"].filter(Boolean).join(" and ");
  if (missing) {
    return (
      <span className="qc-identity warn" title={`Git needs user.name and user.email to commit. Set them with git config --global user.name "Your Name" and git config --global user.email you@example.com`}>
        {missing} not set
      </span>
    );
  }
  return (
    <span className="qc-identity" title={`Commits are made as ${name} <${email}> (git config user.name and user.email)`}>
      {name} &lt;{email}&gt;
    </span>
  );
}
