import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GitService, LogService } from "../../../bindings/quickcommit";
import { Chevron } from "../../icons";
import { FileIcon, FolderIcon } from "../FileTypeIcon";
import { languageFor, monaco } from "../../monaco";
import { Dialog, openDialog } from "../../ui/Dialog";
import { errorMessage } from "../../util";
import { shortHash } from "./model";

/** Show Repository at Revision: the file tree of a commit and a read-only viewer. */
export function openRepositoryDialog(root: string, hash: string, dark: boolean) {
  return openDialog((close) => <RepositoryDialog root={root} hash={hash} dark={dark} close={close} />);
}

interface Dir {
  name: string;
  path: string;
  dirs: Map<string, Dir>;
  files: string[];
}

function buildDirs(paths: string[]): Dir {
  const root: Dir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let d = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let c = d.dirs.get(parts[i]);
      if (!c) {
        c = { name: parts[i], path: parts.slice(0, i + 1).join("/"), dirs: new Map(), files: [] };
        d.dirs.set(parts[i], c);
      }
      d = c;
    }
    d.files.push(p);
  }
  return root;
}

interface Row {
  kind: "dir" | "file";
  path: string;
  name: string;
  depth: number;
  open?: boolean;
}

const ROW_H = 22;

function RepositoryDialog({ root, hash, dark, close }: { root: string; hash: string; dark: boolean; close: () => void }) {
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    LogService.RepositoryFiles(root, hash)
      .then((p) => setPaths(p ?? []))
      .catch((err) => setError(errorMessage(err)));
  }, [root, hash]);

  const tree = useMemo(() => (paths ? buildDirs(paths) : null), [paths]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!tree || !paths) return out;
    const needle = q.trim().toLowerCase();
    if (needle) {
      for (const p of paths) if (p.toLowerCase().includes(needle)) out.push({ kind: "file", path: p, name: p, depth: 0 });
      return out;
    }
    const walk = (d: Dir, depth: number) => {
      for (const c of [...d.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        const open = expanded.has(c.path);
        out.push({ kind: "dir", path: c.path, name: c.name, depth, open });
        if (open) walk(c, depth + 1);
      }
      for (const f of [...d.files].sort()) out.push({ kind: "file", path: f, name: f.slice(f.lastIndexOf("/") + 1), depth });
    };
    walk(tree, 0);
    return out;
  }, [tree, paths, expanded, q]);

  // Virtualized list.
  const list = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [paths]);
  const first = Math.max(0, Math.floor(scroll / ROW_H) - 5);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW_H) + 5);

  const toggle = (p: string) => {
    const next = new Set(expanded);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setExpanded(next);
  };

  return (
    <Dialog title={`Repository at ${shortHash(hash)}`} onClose={close} large>
      <div className="lg-changes">
        <div className="lg-changes-files lg-repo-files">
          <input className="input lg-repo-search" placeholder="Filter files" value={q} onChange={(e) => setQ(e.target.value)} />
          {error ? (
            <div className="lg-empty error-text">{error}</div>
          ) : !paths ? (
            <div className="lg-empty muted">Loading…</div>
          ) : (
            <div ref={list} className="lg-repo-list" onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
              <div style={{ height: rows.length * ROW_H, position: "relative" }}>
                {rows.slice(first, last).map((r, k) => (
                  <div
                    key={r.path + r.kind}
                    className={`lg-file ${r.path === selected ? "selected" : ""}`}
                    style={{ position: "absolute", left: 0, right: 0, top: (first + k) * ROW_H, height: ROW_H, paddingLeft: 4 + r.depth * 14 }}
                    title={r.path}
                    onClick={() => (r.kind === "dir" ? toggle(r.path) : setSelected(r.path))}
                  >
                    <span className={`chevron ${r.open ? "open" : ""}`}>{r.kind === "dir" && <Chevron size={10} />}</span>
                    {r.kind === "dir" ? <FolderIcon path={r.name} /> : <FileIcon path={r.name} />}
                    <span className="lg-file-name">{r.name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="lg-changes-diff">
          <div className="toolbar">
            <span className="lg-changes-path">{selected ?? "Select a file"}</span>
          </div>
          {selected ? <FileViewer root={root} rev={hash} path={selected} dark={dark} /> : <div className="lg-empty muted">Select a file to view it as it was in {shortHash(hash)}</div>}
        </div>
      </div>
    </Dialog>
  );
}

/** A read-only Monaco view of a file at a revision. */
export function FileViewer({ root, rev, path, dark }: { root: string; rev: string; path: string; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [note, setNote] = useState<string | null>("Loading…");

  useEffect(() => {
    if (!host.current) return;
    const e = monaco.editor.create(host.current, {
      automaticLayout: true,
      readOnly: true,
      domReadOnly: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
    });
    editor.current = e;
    return () => {
      e.getModel()?.dispose();
      e.dispose();
    };
  }, []);

  useEffect(() => {
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  }, [dark]);

  useEffect(() => {
    let stale = false;
    setNote("Loading…");
    GitService.FileAt(root, rev, path)
      .then((f) => {
        if (stale || !editor.current || !f) return;
        if (f.missing) return setNote("The file does not exist at this revision");
        if (f.binary) return setNote("Binary file — no text preview");
        if (f.tooLarge) return setNote("File is too large to preview");
        const prev = editor.current.getModel();
        editor.current.setModel(monaco.editor.createModel(f.content, languageFor(path)));
        prev?.dispose();
        setNote(null);
      })
      .catch((err) => !stale && setNote(errorMessage(err)));
    return () => {
      stale = true;
    };
  }, [root, rev, path]);

  return (
    <div className="revision-diff">
      <div ref={host} className="diff-editor" style={{ display: note ? "none" : "block" }} />
      {note && <div className="diff-placeholder">{note}</div>}
    </div>
  );
}
