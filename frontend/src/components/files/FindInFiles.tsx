import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FilesService, GitService } from "../../../bindings/quickcommit";
import type { FindLine, FindResult } from "../../../bindings/quickcommit/internal/git/models";
import { runAction } from "../../actions";
import { hotkeyLabel } from "../../hotkeys";
import { languageFor, monaco } from "../../monaco";
import { Dialog, openDialog } from "../../ui/Dialog";
import { errorMessage, usePrefersDark } from "../../util";
import { WORKTREE } from "../RevisionDiff";
import { listKeyNav, VirtualList, type VirtualListHandle } from "./VirtualList";
import "./files.css";

interface Options {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/** The last search per project, restored when the dialog opens again. */
const lastSearch = new Map<string, Options>();

/** ⇧⌘F: search the working tree; results grouped by file, Enter opens. */
export function openFindInFiles(root: string, initial?: string) {
  openDialog((close) => <FindDialog root={root} initial={initial} onClose={() => close()} />);
}

type Row = { kind: "file"; path: string; count: number } | { kind: "line"; path: string; line: FindLine };

function FindDialog({ root, initial, onClose }: { root: string; initial?: string; onClose: () => void }) {
  const prev = lastSearch.get(root);
  const [opts, setOpts] = useState<Options>({ caseSensitive: false, wholeWord: false, regex: false, ...prev, query: initial ?? prev?.query ?? "" });
  const [result, setResult] = useState<FindResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [sel, setSel] = useState(1);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const running = useRef<{ cancel: () => void } | null>(null);
  const vl = useRef<VirtualListHandle>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    lastSearch.set(root, opts);
    running.current?.cancel();
    running.current = null;
    if (!opts.query) {
      setResult(null);
      setError(null);
      setSearching(false);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      setSearching(true);
      const p = FilesService.Find(root, { ...opts, maxResults: 2000 });
      running.current = p;
      p.then((res) => {
        if (stale || !res) return;
        setResult(res);
        setError(null);
        setSel(1);
        setCollapsed(new Set());
      })
        .catch((err) => {
          if (stale) return;
          // A cancelled search rejects too; only show real errors.
          if (!/cancel/i.test(errorMessage(err))) setError(errorMessage(err));
        })
        .finally(() => {
          if (!stale) setSearching(false);
          if (running.current === p) running.current = null;
        });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [root, opts]);

  useEffect(() => () => running.current?.cancel(), []);

  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const f of result?.files ?? []) {
      const lines = f.lines ?? [];
      out.push({ kind: "file", path: f.path, count: lines.length });
      if (!collapsed.has(f.path)) for (const line of lines) out.push({ kind: "line", path: f.path, line });
    }
    return out;
  }, [result, collapsed]);

  const cur = rows[Math.min(sel, rows.length - 1)];
  const preview = cur?.kind === "line" ? cur : null;

  const open = (r: Row | undefined) => {
    if (!r) return;
    if (r.kind === "file") {
      onClose();
      runAction("file.open", root, r.path);
      return;
    }
    onClose();
    runAction("file.open", root, r.path, r.line.line);
  };

  const stop = () => {
    running.current?.cancel();
    running.current = null;
    setSearching(false);
  };

  const toggle = (k: keyof Omit<Options, "query">) => setOpts((o) => ({ ...o, [k]: !o[k] }));
  const files = result?.files?.length ?? 0;
  const status = error
    ? null
    : searching
      ? "Searching…"
      : result
        ? `${result.total}${result.truncated ? "+" : ""} ${result.total === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "file" : "files"}${result.truncated ? " (showing the first ones)" : ""} · ${result.engine}`
        : "";

  return (
    <Dialog title={`Find in Files (${hotkeyLabel("mod+shift+f")})`} onClose={onClose} width={960} height="80vh">
      <div className="hf-find">
        <div className="hf-find-bar">
          <input
            ref={inputRef}
            className="input hf-find-input"
            value={opts.query}
            placeholder="Text to find"
            onChange={(e) => setOpts((o) => ({ ...o, query: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                open(cur);
                return;
              }
              if (e.key === "Home" || e.key === "End") return;
              const n = listKeyNav(e, sel, rows.length);
              if (n !== null) {
                setSel(n);
                vl.current?.scrollToIndex(n);
              }
            }}
          />
          <button className={`hf-opt ${opts.caseSensitive ? "on" : ""}`} title="Match case" aria-pressed={opts.caseSensitive} onClick={() => toggle("caseSensitive")}>
            Aa
          </button>
          <button className={`hf-opt ${opts.wholeWord ? "on" : ""}`} title="Words" aria-pressed={opts.wholeWord} onClick={() => toggle("wholeWord")}>
            W
          </button>
          <button className={`hf-opt ${opts.regex ? "on" : ""}`} title="Regex" aria-pressed={opts.regex} onClick={() => toggle("regex")}>
            .*
          </button>
        </div>
        <div className="hf-find-status small">
          {error ? <span className="error-text">{error}</span> : <span className="muted">{status}</span>}
          {searching && (
            <button className="link" onClick={stop}>
              Stop
            </button>
          )}
        </div>
        <div className="hf-find-results">
          {rows.length === 0 ? (
            <div className="muted small hf-find-empty">{opts.query && result && !searching ? "Nothing found" : !opts.query ? "Type to search tracked and untracked files (ignored files are skipped)" : ""}</div>
          ) : (
            <VirtualList
              ref={vl}
              tabIndex={-1}
              count={rows.length}
              rowHeight={22}
              renderRow={(i, style) => {
                const r = rows[i];
                if (r.kind === "file") {
                  const slash = r.path.lastIndexOf("/");
                  return (
                    <div
                      key={`f:${r.path}`}
                      style={style}
                      className={`hf-row hf-find-file ${i === sel ? "selected" : ""}`}
                      onMouseDown={() => setSel(i)}
                      onDoubleClick={() => open(r)}
                    >
                      <span
                        className={`chevron ${collapsed.has(r.path) ? "" : "open"}`}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          setCollapsed((c) => {
                            const n = new Set(c);
                            if (n.has(r.path)) n.delete(r.path);
                            else n.add(r.path);
                            return n;
                          });
                        }}
                      >
                        ›
                      </span>
                      <span className="hf-name">{r.path.slice(slash + 1)}</span>
                      <span className="hf-dir muted">{slash > 0 ? r.path.slice(0, slash) : ""}</span>
                      <span className="muted small">{r.count}</span>
                    </div>
                  );
                }
                return (
                  <div
                    key={`l:${r.path}:${r.line.line}`}
                    style={style}
                    className={`hf-row hf-find-line ${i === sel ? "selected" : ""}`}
                    onMouseDown={() => setSel(i)}
                    onDoubleClick={() => open(r)}
                  >
                    <span className="hf-lineno muted">{r.line.line}</span>
                    <MatchText line={r.line} />
                  </div>
                );
              }}
            />
          )}
        </div>
        <div className="hf-find-preview">{preview ? <Preview root={root} path={preview.path} line={preview.line} /> : <div className="muted small hf-find-empty">Select a match to preview it</div>}</div>
      </div>
    </Dialog>
  );
}

function MatchText({ line }: { line: FindLine }) {
  const text = line.text;
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [i, r] of (line.ranges ?? []).entries()) {
    if (r.start < at) continue;
    if (r.start > at) parts.push(<span key={`t${i}`}>{text.slice(at, r.start)}</span>);
    parts.push(<mark key={`m${i}`}>{text.slice(r.start, r.end)}</mark>);
    at = r.end;
  }
  parts.push(<span key="rest">{text.slice(at)}</span>);
  return <span className="hf-match-text">{parts}</span>;
}

/** A small read-only editor showing the match in context. */
function Preview({ root, path, line }: { root: string; path: string; line: FindLine }) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const deco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const loadedPath = useRef<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const dark = usePrefersDark();

  useLayoutEffect(() => {
    if (!host.current) return;
    const e = monaco.editor.create(host.current, {
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      contextmenu: false,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 12,
      lineHeight: 18,
      folding: false,
      renderLineHighlight: "none",
    });
    ed.current = e;
    deco.current = e.createDecorationsCollection();
    return () => {
      const m = e.getModel();
      e.dispose();
      m?.dispose();
    };
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  useEffect(() => {
    let stale = false;
    const show = () => {
      const e = ed.current;
      if (!e) return;
      e.revealLineInCenter(line.line);
      // Highlight the matched ranges (columns are UTF-16 offsets in the shown text,
      // which equals the file's line unless it was shortened).
      const shortened = line.text.startsWith("…");
      deco.current?.set([
        { range: new monaco.Range(line.line, 1, line.line, 1), options: { isWholeLine: true, className: "hf-line-flash" } },
        ...(shortened ? [] : (line.ranges ?? []).map((r) => ({ range: new monaco.Range(line.line, r.start + 1, line.line, r.end + 1), options: { inlineClassName: "hf-find-hit" } }))),
      ]);
    };
    if (loadedPath.current === path) {
      show();
      return;
    }
    GitService.FileAt(root, WORKTREE, path)
      .then((fc) => {
        const e = ed.current;
        if (stale || !fc || !e) return;
        if (fc.binary || fc.tooLarge || fc.missing) {
          setNote(fc.missing ? "The file is gone" : "No preview");
          return;
        }
        setNote(null);
        const prevModel = e.getModel();
        e.setModel(monaco.editor.createModel(fc.content, languageFor(path)));
        prevModel?.dispose();
        loadedPath.current = path;
        show();
      })
      .catch((err) => !stale && setNote(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, path, line]);

  return (
    <div className="hf-preview">
      <div className="hf-preview-path muted small">
        {path}:{line.line}
      </div>
      <div className="hf-preview-body">
        <div ref={host} className="hf-editor" style={{ visibility: note ? "hidden" : "visible" }} />
        {note && <div className="diff-placeholder">{note}</div>}
      </div>
    </div>
  );
}
