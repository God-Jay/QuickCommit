import { monaco } from "../../monaco";

interface Anchor {
  /** 0-based source line, possibly fractional. */
  line: number;
  /** Offset in the preview's scrolled content. */
  top: number;
}

/**
 * Keeps the text and the preview of a Markdown file showing the same place.
 * The pane the user last used drives; the other follows. The preview's
 * blocks carry their source line (data-line), and positions between two
 * blocks are interpolated.
 */
export class ScrollSync {
  driver: "editor" | "preview" = "editor";
  private anchors: Anchor[] | null = null;

  constructor(
    private editor: monaco.editor.IStandaloneCodeEditor,
    private preview: HTMLElement,
  ) {}

  /** The preview's layout changed: measure its blocks again. */
  invalidate() {
    this.anchors = null;
  }

  /** Moves the pane that follows to where the driving one is. */
  follow() {
    if (this.driver === "editor") this.fromEditor();
    else this.fromPreview();
  }

  private lineCount() {
    return this.editor.getModel()?.getLineCount() ?? 1;
  }

  private getAnchors(): Anchor[] {
    if (this.anchors) return this.anchors;
    const p = this.preview;
    const base = p.getBoundingClientRect().top - p.scrollTop;
    const raw: Anchor[] = [];
    p.querySelectorAll<HTMLElement>("[data-line]").forEach((el) => {
      const line = Number(el.dataset.line);
      if (Number.isFinite(line)) raw.push({ line, top: el.getBoundingClientRect().top - base });
    });
    raw.sort((a, b) => a.line - b.line || a.top - b.top);
    const out: Anchor[] = [{ line: 0, top: 0 }];
    for (const a of raw) {
      const last = out[out.length - 1];
      // Hidden blocks (closed <details>) measure at 0; nested ones repeat a line.
      if (a.line <= last.line || a.top < last.top) continue;
      out.push(a);
    }
    out.push({ line: this.lineCount(), top: Math.max(out[out.length - 1].top, p.scrollHeight) });
    this.anchors = out;
    return out;
  }

  /** The top of line (0-based, fractional) in the editor's scrolled content. */
  private editorTop(line: number) {
    const e = this.editor;
    const count = this.lineCount();
    const n = Math.min(count, Math.floor(line) + 1);
    const top = e.getTopForLineNumber(n);
    const next = n < count ? e.getTopForLineNumber(n + 1) : top + e.getOption(monaco.editor.EditorOption.lineHeight);
    return top + Math.min(1, line - (n - 1)) * Math.max(0, next - top);
  }

  fromEditor() {
    const e = this.editor;
    const p = this.preview;
    const st = e.getScrollTop();
    const max = e.getScrollHeight() - e.getLayoutInfo().height;
    if (max > 0 && st >= max - 1) {
      p.scrollTop = p.scrollHeight;
      return;
    }
    const count = this.lineCount();
    const first = e.getVisibleRanges()[0]?.startLineNumber ?? 1;
    const top = e.getTopForLineNumber(first);
    const next = first < count ? e.getTopForLineNumber(first + 1) : top;
    const frac = next > top ? Math.min(1, Math.max(0, (st - top) / (next - top))) : 0;
    const line = first - 1 + frac;
    const a = this.getAnchors();
    let i = 0;
    while (i + 1 < a.length && a[i + 1].line <= line) i++;
    const b = a[i + 1];
    p.scrollTop = b && b.line > a[i].line ? a[i].top + ((line - a[i].line) / (b.line - a[i].line)) * (b.top - a[i].top) : a[i].top;
  }

  fromPreview() {
    const e = this.editor;
    const p = this.preview;
    const st = p.scrollTop;
    const max = p.scrollHeight - p.clientHeight;
    if (max > 0 && st >= max - 1) {
      e.setScrollTop(e.getScrollHeight());
      return;
    }
    const a = this.getAnchors();
    let i = 0;
    while (i + 1 < a.length && a[i + 1].top <= st) i++;
    const b = a[i + 1];
    const line = b && b.top > a[i].top ? a[i].line + ((st - a[i].top) / (b.top - a[i].top)) * (b.line - a[i].line) : a[i].line;
    e.setScrollTop(this.editorTop(line));
  }
}
