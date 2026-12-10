import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { checkState, nodeFiles, type Row } from "../tree";
import { Chevron } from "../icons";
import { FileIcon, FolderIcon } from "./FileTypeIcon";

const ROW_HEIGHT = 22;
const OVERSCAN = 8;

interface Props {
  rows: Row[];
  checked: Set<string>;
  /** Files with only some hunks or lines included: shown half-checked. */
  partial?: Set<string>;
  selectedId: string | null;
  collapsed: Set<string>;
  onSelect: (id: string) => void;
  onToggleCheck: (paths: string[], check: boolean) => void;
  onToggleCollapse: (id: string, collapse?: boolean) => void;
  /** Right click on a row (it is selected first). */
  onContextMenu?: (row: Row, e: React.MouseEvent) => void;
  /** Double click or Enter on a file. */
  onOpen?: (row: Row) => void;
  /** Files dragged onto a changelist root. */
  onDropOnList?: (listId: string, paths: string[]) => void;
}

/** A virtualized, keyboard-driven tree of changed files with tri-state checkboxes. */
export function ChangesTree({ rows, checked, partial, selectedId, collapsed, onSelect, onToggleCheck, onToggleCollapse, onContextMenu, onOpen, onDropOnList }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const [dropId, setDropId] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const selectedIndex = rows.findIndex((r) => r.node.id === selectedId);

  // Keep the selected row in view when it moves by keyboard.
  useEffect(() => {
    const el = ref.current;
    if (!el || selectedIndex < 0) return;
    const top = selectedIndex * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  }, [selectedIndex]);

  const toggleNode = (row: Row) => {
    const files = nodeFiles(row.node);
    if (files.length === 0) return;
    onToggleCheck(files, checkState(row.node, checked, partial) !== "checked");
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0) return;
    const row = rows[selectedIndex];
    const select = (i: number) => onSelect(rows[Math.max(0, Math.min(rows.length - 1, i))].node.id);
    const isOpen = row && row.node.children.length > 0 && !collapsed.has(row.node.id);
    switch (e.key) {
      case "ArrowDown":
        select(selectedIndex < 0 ? 0 : selectedIndex + 1);
        break;
      case "ArrowUp":
        select(selectedIndex < 0 ? 0 : selectedIndex - 1);
        break;
      case "Home":
        select(0);
        break;
      case "End":
        select(rows.length - 1);
        break;
      case "PageDown":
        select(selectedIndex + Math.floor(height / ROW_HEIGHT));
        break;
      case "PageUp":
        select(selectedIndex - Math.floor(height / ROW_HEIGHT));
        break;
      case "ArrowRight":
        if (!row) return;
        if (row.node.children.length > 0 && collapsed.has(row.node.id)) onToggleCollapse(row.node.id, false);
        else if (isOpen) select(selectedIndex + 1);
        break;
      case "ArrowLeft":
        if (!row) return;
        if (isOpen) onToggleCollapse(row.node.id, true);
        else if (row.parentId) onSelect(row.parentId);
        break;
      case " ":
        if (row) toggleNode(row);
        break;
      case "Enter":
        if (!row) return;
        if (row.node.children.length > 0) onToggleCollapse(row.node.id);
        else if (row.node.kind === "file") onOpen?.(row);
        break;
      case "ContextMenu":
        if (!row || !onContextMenu) return;
        {
          const el = ref.current?.querySelector<HTMLElement>(".row.selected");
          const r = el?.getBoundingClientRect();
          onContextMenu(row, { clientX: (r?.left ?? 0) + 40, clientY: (r?.bottom ?? 0), preventDefault: () => {} } as React.MouseEvent);
        }
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);

  return (
    <div
      ref={ref}
      className="tree"
      tabIndex={0}
      role="tree"
      aria-label="Changes"
      onKeyDown={onKeyDown}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ height: rows.length * ROW_HEIGHT, position: "relative" }}>
        {rows.slice(first, last).map((row, i) => {
          const index = first + i;
          const { node } = row;
          const state = checkState(node, checked, partial);
          const hasChildren = node.children.length > 0;
          const open = hasChildren && !collapsed.has(node.id);
          const disabled = nodeFiles(node).length === 0;
          const status = node.change?.status;
          const isList = node.kind === "root" && node.listId !== undefined && node.listId !== "";
          return (
            <div
              key={node.id}
              role="treeitem"
              aria-selected={node.id === selectedId}
              aria-expanded={hasChildren ? open : undefined}
              className={`row ${node.id === selectedId ? "selected" : ""} ${dropId === node.id ? "qc-drop" : ""}`}
              style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT, paddingLeft: 4 + row.depth * 16 }}
              title={node.kind === "root" && node.comment ? node.comment : undefined}
              draggable={node.kind !== "root" && nodeFiles(node).length > 0 && !!onDropOnList}
              onDragStart={(e) => {
                e.dataTransfer.setData("application/x-qc-paths", JSON.stringify(row.node.kind === "file" && row.node.change ? [row.node.change.path] : nodeFiles(row.node)));
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!isList || !e.dataTransfer.types.includes("application/x-qc-paths")) return;
                e.preventDefault();
                setDropId(node.id);
              }}
              onDragLeave={() => dropId === node.id && setDropId(null)}
              onDrop={(e) => {
                setDropId(null);
                const raw = e.dataTransfer.getData("application/x-qc-paths");
                if (!isList || !raw) return;
                e.preventDefault();
                onDropOnList?.(node.listId!, JSON.parse(raw) as string[]);
              }}
              onMouseDown={(e) => e.button === 0 && onSelect(node.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                onSelect(node.id);
                onContextMenu?.(row, e);
              }}
              onDoubleClick={() => (hasChildren ? onToggleCollapse(node.id) : node.kind === "file" && onOpen?.(row))}
            >
              <span
                className={`chevron ${open ? "open" : ""} ${hasChildren ? "" : "hidden"}`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  onSelect(node.id);
                  onToggleCollapse(node.id);
                }}
              >
                <Chevron />
              </span>
              <input
                type="checkbox"
                className="check"
                tabIndex={-1}
                disabled={disabled}
                checked={state === "checked"}
                ref={(el) => {
                  if (el) el.indeterminate = state === "mixed";
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onChange={() => toggleNode(row)}
              />
              {node.kind === "file" ? (
                <span className="icon">
                  <FileIcon path={node.name} />
                </span>
              ) : node.kind === "dir" ? (
                <span className="icon">
                  <FolderIcon path={node.name} />
                </span>
              ) : null}
              <span className={`name ${node.kind} ${status ? `st-${status}` : ""} ${node.active ? "qc-active-list" : ""}`}>{node.name}</span>
              {node.change?.origPath && <span className="hint">← {node.change.origPath}</span>}
              {node.hint && <span className="hint">{node.hint}</span>}
              {node.kind !== "file" && (
                <span className="count">
                  {countFiles(node)} {countFiles(node) === 1 ? "file" : "files"}
                </span>
              )}
              {node.kind === "root" && node.comment && <span className="qc-list-comment">{node.comment.split("\n", 1)[0]}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function countFiles(node: Row["node"]): number {
  if (node.kind === "file") return 1;
  return node.children.reduce((n, c) => n + countFiles(c), 0);
}
