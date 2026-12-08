import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { GitService } from "../../bindings/quickcommit";
import type { Change, DiffContent } from "../../bindings/quickcommit/internal/git/models";
import { languageFor, monaco } from "../monaco";
import { ArrowDown, ArrowUp } from "../icons";
import { errorMessage, usePersistentState } from "../util";

export interface DiffViewHandle {
  goToDiff(target: "next" | "previous"): void;
}

interface Props {
  root: string;
  change: Change | null;
  /** Bumped after a refresh so the open file is reloaded from disk. */
  version: number;
  dark: boolean;
}

type Load =
  | { kind: "empty" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; diff: DiffContent };

const STATUS_LABEL: Record<string, string> = {
  modified: "Modified",
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  untracked: "Unversioned",
  conflict: "Conflict",
};

/** Side-by-side or unified diff of one file: HEAD on the left, working tree on the right. */
export const DiffView = forwardRef<DiffViewHandle, Props>(function DiffView({ root, change, version, dark }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const [load, setLoad] = useState<Load>({ kind: "empty" });
  const [sideBySide, setSideBySide] = usePersistentState("qc.diff.sideBySide", true);
  const [ignoreWhitespace, setIgnoreWhitespace] = usePersistentState("qc.diff.ignoreWhitespace", false);
  const [collapseUnchanged, setCollapseUnchanged] = usePersistentState("qc.diff.collapseUnchanged", false);

  useImperativeHandle(ref, () => ({
    goToDiff: (target) => editor.current?.goToDiff(target),
  }));

  // Create the editor once.
  useEffect(() => {
    if (!host.current) return;
    const e = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderOverviewRuler: true,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
      renderMarginRevertIcon: false,
      useInlineViewWhenSpaceIsLimited: false,
      diffAlgorithm: "advanced",
    });
    editor.current = e;
    return () => {
      const model = e.getModel();
      e.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  useEffect(() => {
    editor.current?.updateOptions({
      renderSideBySide: sideBySide,
      ignoreTrimWhitespace: ignoreWhitespace,
      hideUnchangedRegions: { enabled: collapseUnchanged, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
    });
  }, [sideBySide, ignoreWhitespace, collapseUnchanged]);

  // Load the selected file; ignore answers that arrive after the selection moved on.
  useEffect(() => {
    if (!change) {
      setLoad({ kind: "empty" });
      return;
    }
    let stale = false;
    setLoad((prev) => (prev.kind === "ready" && prev.diff.path === change.path ? prev : { kind: "loading" }));
    GitService.FileDiff(root, change)
      .then((diff) => {
        if (stale || !diff) return;
        setLoad({ kind: "ready", diff });
      })
      .catch((err) => !stale && setLoad({ kind: "error", message: errorMessage(err) }));
    return () => {
      stale = true;
    };
  }, [root, change, version]);

  // Swap models when content arrives.
  useEffect(() => {
    const e = editor.current;
    if (!e || load.kind !== "ready") return;
    const d = load.diff;
    if (d.binary || d.tooLarge || d.submodule) return;
    const prev = e.getModel();
    const lang = languageFor(d.path);
    const sameFile = prev?.modified.uri.path === `/${d.path}`;
    if (sameFile && prev && prev.original.getValue() === d.original && prev.modified.getValue() === d.modified) return;
    const stamp = Date.now();
    e.setModel({
      original: monaco.editor.createModel(d.original, lang, monaco.Uri.from({ scheme: "head", path: `/${d.path}`, query: String(stamp) })),
      modified: monaco.editor.createModel(d.modified, lang, monaco.Uri.from({ scheme: "work", path: `/${d.path}`, query: String(stamp) })),
    });
    prev?.original.dispose();
    prev?.modified.dispose();
    if (!sameFile) {
      // Jump to the first change once the diff has been computed.
      const sub = e.onDidUpdateDiff(() => {
        sub.dispose();
        e.goToDiff("next");
      });
    }
  }, [load]);

  const showEditor = load.kind === "ready" && !load.diff.binary && !load.diff.tooLarge && !load.diff.submodule;
  let placeholder = "";
  if (load.kind === "empty") placeholder = "Select a file to see its changes";
  else if (load.kind === "loading") placeholder = "Loading…";
  else if (load.kind === "error") placeholder = load.message;
  else if (load.diff.submodule) placeholder = "Submodule changes are not previewed";
  else if (load.diff.binary) placeholder = "Binary file — no text preview";
  else if (load.diff.tooLarge) placeholder = "File is too large to preview";

  return (
    <section className="diff">
      <header className="diff-toolbar">
        <button className="icon-btn" title="Previous change (⇧F7)" onClick={() => editor.current?.goToDiff("previous")} disabled={!showEditor}>
          <ArrowUp />
        </button>
        <button className="icon-btn" title="Next change (F7)" onClick={() => editor.current?.goToDiff("next")} disabled={!showEditor}>
          <ArrowDown />
        </button>
        <span className="sep" />
        <select value={sideBySide ? "side" : "unified"} onChange={(e) => setSideBySide(e.target.value === "side")} title="Viewer mode">
          <option value="side">Side-by-side</option>
          <option value="unified">Unified</option>
        </select>
        <label className="toggle" title="Ignore leading and trailing whitespace">
          <input type="checkbox" checked={ignoreWhitespace} onChange={(e) => setIgnoreWhitespace(e.target.checked)} />
          Ignore whitespace
        </label>
        <label className="toggle" title="Collapse unchanged fragments">
          <input type="checkbox" checked={collapseUnchanged} onChange={(e) => setCollapseUnchanged(e.target.checked)} />
          Collapse unchanged
        </label>
        <span className="diff-title">
          {change && (
            <>
              <span className={`badge st-${change.status}`}>{STATUS_LABEL[change.status] ?? change.status}</span>
              <span className="path">{change.origPath ? `${change.origPath} → ${change.path}` : change.path}</span>
            </>
          )}
        </span>
      </header>
      <div className="diff-body">
        <div ref={host} className="diff-editor" style={{ visibility: showEditor ? "visible" : "hidden" }} />
        {!showEditor && <div className={`diff-placeholder ${load.kind === "error" ? "error" : ""}`}>{placeholder}</div>}
      </div>
    </section>
  );
});
