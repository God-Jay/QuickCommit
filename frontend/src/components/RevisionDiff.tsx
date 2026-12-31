import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { GitService } from "../../bindings/quickcommit";
import type { FileContent } from "../../bindings/quickcommit/internal/git/models";
import { languageFor, monaco } from "../monaco";
import { errorMessage } from "../util";
import { useChangeNavigation, type Dir } from "./diffNav";
import { isBinaryMedia } from "./files/media";
import { MediaDiff } from "./files/MediaViewer";

export const WORKTREE = "WORKTREE";

export interface RevisionDiffProps {
  root: string;
  /** Path on the right side. */
  path: string;
  /** Path on the left side, when the file was renamed. */
  oldPath?: string;
  /** Left revision: hash, branch, "HEAD~1"…; "" for an empty left side (file added). */
  from: string;
  /** Right revision; WORKTREE for the file on disk; "" for an empty right side (file deleted). */
  to: string;
  dark: boolean;
  sideBySide?: boolean;
  ignoreWhitespace?: boolean;
  /**
   * Open each file at its first change, with F7/⇧F7 (and the handle's
   * goToDiff) stepping through the changes. Read once, when created.
   */
  navigable?: boolean;
  /** Past the first or last change: the previous or next file (see useChangeNavigation). */
  onNavigateFile?: (dir: Dir) => boolean;
  adjacentFile?: (dir: Dir) => string | null;
}

export interface RevisionDiffHandle {
  /** With focus, the editor takes the focus (the toolbar's arrows). */
  goToDiff(target: Dir, focus?: boolean): void;
}

/**
 * Read-only diff of one file between two revisions (or a revision and the
 * working tree). The building block for commit details, file history and
 * branch comparisons.
 */
export const RevisionDiff = forwardRef<RevisionDiffHandle, RevisionDiffProps>(function RevisionDiff(
  { root, path, oldPath, from, to, dark, sideBySide = true, ignoreWhitespace = false, navigable = false, onNavigateFile, adjacentFile },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [note, setNote] = useState<string | null>("Loading…");
  // Images, PDFs, audio, video: both versions side by side instead of text.
  const media = isBinaryMedia(path);
  const nav = useChangeNavigation(editor, { onNavigateFile, adjacentFile, sideBySide, anchors: note || media ? () => [] : undefined }, `${from}..${to}:${path}`);
  const navRef = useRef(nav);
  navRef.current = nav;
  const navigableAtStart = useRef(navigable);
  useImperativeHandle(ref, () => ({ goToDiff: (t, focus) => navRef.current.goToDiff(t, focus) }));

  useEffect(() => {
    if (!host.current) return;
    const e = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
      renderMarginRevertIcon: false,
      useInlineViewWhenSpaceIsLimited: false,
    });
    editor.current = e;
    if (navigableAtStart.current) {
      for (const ed of [e.getModifiedEditor(), e.getOriginalEditor()]) {
        ed.addCommand(monaco.KeyCode.F7, () => navRef.current.goToDiff("next"));
        ed.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F7, () => navRef.current.goToDiff("previous"));
      }
    }
    return () => {
      const m = e.getModel();
      e.dispose();
      m?.original.dispose();
      m?.modified.dispose();
    };
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  useEffect(() => {
    editor.current?.updateOptions({ renderSideBySide: sideBySide, ignoreTrimWhitespace: ignoreWhitespace });
  }, [sideBySide, ignoreWhitespace]);

  useEffect(() => {
    if (media) return;
    let stale = false;
    const empty: FileContent = { content: "", missing: true, binary: false, tooLarge: false };
    const load = (rev: string, p: string) => (rev ? GitService.FileAt(root, rev, p) : Promise.resolve(empty));
    Promise.all([load(from, oldPath || path), load(to, path)])
      .then(([a, b]) => {
        if (stale || !editor.current) return;
        if (!a || !b) return;
        if (a.binary || b.binary) return setNote("Binary file — no text preview");
        if (a.tooLarge || b.tooLarge) return setNote("File is too large to preview");
        const lang = languageFor(path);
        const prev = editor.current.getModel();
        editor.current.setModel({
          original: monaco.editor.createModel(a.content ?? "", lang),
          modified: monaco.editor.createModel(b.content ?? "", lang),
        });
        prev?.original.dispose();
        prev?.modified.dispose();
        setNote(null);
        if (navigableAtStart.current) navRef.current.revealOnLoad();
      })
      .catch((err) => !stale && setNote(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, path, oldPath, from, to, media]);

  return (
    <div className="revision-diff">
      <div ref={host} className="diff-editor" style={{ display: note || media ? "none" : "block" }} />
      {media ? (
        <MediaDiff
          key={`${from}..${to}:${path}`}
          root={root}
          left={from ? { rev: from, path: oldPath || path } : "Nothing here: the file was added"}
          right={to ? { rev: to, path } : "Nothing here: the file was deleted"}
        />
      ) : (
        note && <div className="diff-placeholder">{note}</div>
      )}
      {nav.hint}
    </div>
  );
});
