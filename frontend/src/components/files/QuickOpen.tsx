import { useEffect, useMemo, useRef, useState } from "react";
import { runAction } from "../../actions";
import { Dialog, openDialog } from "../../ui/Dialog";
import { FileIcon } from "../FileTypeIcon";
import { hotkeyLabel } from "../../hotkeys";
import { fuzzyFilter, splitLineSuffix, type FuzzyMatch } from "./fuzzy";
import { getFileList, loadFileList, recentFiles, type FileList } from "./store";
import { listKeyNav, VirtualList, type VirtualListHandle } from "./VirtualList";
import "./files.css";

/** ⇧⌘O: fuzzy file name search over the project's files. */
export function openGoToFile(root: string) {
  openDialog((close) => <PathPicker root={root} mode="files" onClose={() => close()} />);
}

/** ⌘E: recently opened files. */
export function openRecentFiles(root: string) {
  openDialog((close) => <PathPicker root={root} mode="recent" onClose={() => close()} />);
}

function Highlighted({ text, positions, offset }: { text: string; positions: Set<number>; offset: number }) {
  const out: React.ReactNode[] = [];
  let run = "";
  let runHit = false;
  const flush = (key: number) => {
    if (!run) return;
    out.push(runHit ? <mark key={key}>{run}</mark> : <span key={key}>{run}</span>);
    run = "";
  };
  for (let i = 0; i < text.length; i++) {
    const hit = positions.has(i + offset);
    if (hit !== runHit) {
      flush(i);
      runHit = hit;
    }
    run += text[i];
  }
  flush(text.length);
  return <>{out}</>;
}

function PathPicker({ root, mode, onClose }: { root: string; mode: "files" | "recent"; onClose: () => void }) {
  const [list, setList] = useState<FileList | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const vl = useRef<VirtualListHandle>(null);
  const recent = useMemo(() => recentFiles(root), [root]);

  useEffect(() => {
    // Show what's cached at once, then the current list.
    getFileList(root)
      .then((l) => {
        setList(l);
        return loadFileList(root);
      })
      .then((l) => l && setList(l))
      .catch(() => undefined);
  }, [root]);

  const { query, line } = splitLineSuffix(q);
  const matches: FuzzyMatch[] = useMemo(() => {
    if (mode === "recent") {
      const existing = list ? new Set(list.files.files ?? []) : null;
      const paths = recent.filter((p) => !existing || existing.has(p));
      if (!query) return paths.map((path) => ({ path, score: 0, positions: [] }));
      return fuzzyFilter(query, paths, 100);
    }
    if (!list) return [];
    const files = list.files.files ?? [];
    if (!query) {
      // Recent files first, before anything is typed.
      const set = new Set(files);
      return recent.filter((p) => set.has(p)).map((path) => ({ path, score: 0, positions: [] }));
    }
    return fuzzyFilter(query, files, 200);
  }, [mode, list, recent, query]);

  useEffect(() => {
    setSel(0);
    vl.current?.scrollToIndex(0);
  }, [query]);

  const choose = (m: FuzzyMatch | undefined) => {
    if (!m) return;
    onClose();
    runAction("file.open", root, m.path, line);
  };

  const title = mode === "files" ? `Go to File (${hotkeyLabel("mod+shift+o")})` : `Recent Files (${hotkeyLabel("mod+e")})`;
  return (
    <Dialog title={title} onClose={onClose} width={640}>
      <input
        className="input"
        value={q}
        placeholder={mode === "files" ? "File name or path, e.g. viewer.tsx or src/fv; add :line to jump" : "Filter recent files"}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            choose(matches[sel]);
            return;
          }
          if (e.key === "Home" || e.key === "End") return;
          const n = listKeyNav(e, sel, matches.length);
          if (n !== null) {
            setSel(n);
            vl.current?.scrollToIndex(n);
          }
        }}
      />
      <div className="hf-picker tall">
        {mode === "files" && !list ? (
          <div className="muted small">Loading files…</div>
        ) : matches.length === 0 ? (
          <div className="muted small">{query ? "Nothing found" : mode === "recent" ? "No recent files" : "Type to search the project's files"}</div>
        ) : (
          <VirtualList
            ref={vl}
            tabIndex={-1}
            count={matches.length}
            rowHeight={26}
            renderRow={(i, style) => {
              const m = matches[i];
              const slash = m.path.lastIndexOf("/");
              const name = m.path.slice(slash + 1);
              const dir = slash > 0 ? m.path.slice(0, slash) : "";
              const pos = new Set(m.positions);
              const status = list?.status.get(m.path);
              return (
                <div key={m.path} style={style} className={`hf-row hf-path-row ${i === sel ? "selected" : ""}`} onMouseDown={() => setSel(i)} onClick={() => choose(m)} title={m.path}>
                  <span className="icon">
                    <FileIcon path={m.path} />
                  </span>
                  <span className={`hf-name ${status ? `st-${status}` : ""}`}>
                    <Highlighted text={name} positions={pos} offset={slash + 1} />
                  </span>
                  <span className="hf-dir muted">
                    <Highlighted text={dir} positions={pos} offset={0} />
                  </span>
                </div>
              );
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
