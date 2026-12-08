import { useEffect, useRef, useState } from "react";
import { GitService } from "../../bindings/quickcommit";
import type { FileContent } from "../../bindings/quickcommit/internal/git/models";
import { languageFor, monaco } from "../monaco";
import { errorMessage } from "../util";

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
}

/**
 * Read-only diff of one file between two revisions (or a revision and the
 * working tree). The building block for commit details, file history and
 * branch comparisons.
 */
export function RevisionDiff({ root, path, oldPath, from, to, dark, sideBySide = true, ignoreWhitespace = false }: RevisionDiffProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [note, setNote] = useState<string | null>("Loading…");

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
      })
      .catch((err) => !stale && setNote(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, path, oldPath, from, to]);

  return (
    <div className="revision-diff">
      <div ref={host} className="diff-editor" style={{ visibility: note ? "hidden" : "visible" }} />
      {note && <div className="diff-placeholder">{note}</div>}
    </div>
  );
}
