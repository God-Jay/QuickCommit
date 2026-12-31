import { Browser, Clipboard } from "@wailsio/runtime";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { FilesService } from "../../../bindings/quickcommit";
import { useRepoChanged } from "../../api";
import { matchHotkey } from "../../hotkeys";
import { monaco } from "../../monaco";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { notify } from "../../ui/toast";
import { WORKTREE } from "../RevisionDiff";
import { copyText, joinPath } from "./dialogs";
import { HEADING_ID_PREFIX, isExternal, renderMarkdown, resolveRepoPath } from "./markdown";
import { openViewerTab } from "./store";

interface Props {
  root: string;
  /** WORKTREE or a revision: where relative images and links are read from. */
  rev: string;
  path: string;
  text: string;
  /** The scrolling element, for scroll sync. */
  scrollRef: React.RefObject<HTMLDivElement>;
  style?: React.CSSProperties;
  className?: string;
  /** After each render (the blocks moved). */
  onRendered?: () => void;
}

/** The rendered Markdown of a file: read-only, links open in the viewer or the browser. */
export function MarkdownPreview({ root, rev, path, text, scrollRef, style, className, onRendered }: Props) {
  const body = useRef<HTMLDivElement>(null);
  const images = useRef(new Map<string, Promise<string>>());
  const [imagesGen, setImagesGen] = useState(0);
  const html = useMemo(() => renderMarkdown(text), [text]);
  const rendered = useRef(onRendered);
  rendered.current = onRendered;

  useRepoChanged(root, () => {
    if (rev !== WORKTREE) return;
    images.current.clear();
    setImagesGen((g) => g + 1);
  });

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    el.innerHTML = html;
    taskLists(el);
    el.querySelectorAll("a[href]").forEach((a) => {
      if (!a.getAttribute("title")) a.setAttribute("title", a.getAttribute("href") ?? "");
    });
    highlightCode(el);
    rendered.current?.();
  }, [html]);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    el.querySelectorAll<HTMLImageElement>("img[data-repo-src]").forEach((img) => {
      const src = img.dataset.repoSrc ?? "";
      const p = resolveRepoPath(path, src);
      if (!p) return broken(img, `${src} is outside the repository`);
      let url = images.current.get(p);
      if (!url) {
        url = FilesService.Image(root, rev, p);
        images.current.set(p, url);
      }
      url.then(
        (u) => {
          if (!img.isConnected) return;
          img.src = u;
          img.classList.remove("md-broken");
        },
        (err) => img.isConnected && broken(img, err?.message ?? String(err)),
      );
    });
  }, [html, imagesGen, root, rev, path]);

  const openLink = async (href: string) => {
    if (href.startsWith("#")) {
      const id = safeDecode(href.slice(1));
      const target =
        body.current?.querySelector<HTMLElement>(`[id="${CSS.escape(HEADING_ID_PREFIX + id)}"]`) ?? body.current?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
      const sc = scrollRef.current;
      if (target && sc) sc.scrollTop += target.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8;
      return;
    }
    if (/^(https?|mailto):/i.test(href)) {
      Browser.OpenURL(href);
      return;
    }
    if (isExternal(href)) return;
    const p = resolveRepoPath(path, href);
    if (!p) return;
    if (rev === WORKTREE && (await FilesService.IsDirectory(root, p).catch(() => false))) {
      notify({ kind: "info", title: "Folders don't open in the viewer", message: p });
      return;
    }
    openViewerTab(root, p, { rev: rev === WORKTREE ? undefined : rev });
  };

  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    // Never let the webview navigate away from the app.
    e.preventDefault();
    const href = a.getAttribute("href");
    if (href && e.button === 0) openLink(href);
  };

  const selectedText = () => {
    const sel = window.getSelection();
    return sel && !sel.isCollapsed && body.current?.contains(sel.anchorNode) ? sel.toString() : "";
  };
  const selectAll = () => {
    const el = body.current;
    const sel = window.getSelection();
    if (!el || !sel) return;
    const r = document.createRange();
    r.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(r);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (matchHotkey("mod+a", e.nativeEvent)) {
      e.preventDefault();
      selectAll();
    } else if (matchHotkey("mod+c", e.nativeEvent)) {
      const t = selectedText();
      if (!t) return;
      e.preventDefault();
      Clipboard.SetText(t).catch(() => navigator.clipboard?.writeText(t));
    }
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const t = selectedText();
    const link = (e.target as HTMLElement).closest("a")?.getAttribute("href");
    const items: (MenuItem | false)[] = [
      !!t && { label: "Copy", shortcut: "⌘C", onClick: () => copyText(t, "Copied") },
      { label: "Select All", shortcut: "⌘A", onClick: selectAll },
      !!link && { separator: true },
      !!link && { label: "Copy Link Address", onClick: () => copyText(link, "Link copied") },
      { separator: true },
      { label: "Copy Path", onClick: () => copyText(joinPath(root, path), "Path copied") },
      { label: "Copy Relative Path", onClick: () => copyText(path, "Path copied") },
    ];
    showContextMenu(e, items);
  };

  return (
    <div ref={scrollRef} className={`md-preview ${className ?? ""}`} style={style} tabIndex={0} onClick={onClick} onAuxClick={onClick} onKeyDown={onKeyDown} onContextMenu={onContextMenu}>
      <div ref={body} className="md-body" />
    </div>
  );
}

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function broken(img: HTMLImageElement, why: string) {
  img.removeAttribute("src");
  img.classList.add("md-broken");
  img.title = why;
}

/** GitHub task lists: "- [ ] todo" and "- [x] done" get a check box. */
function taskLists(el: HTMLElement) {
  el.querySelectorAll("li").forEach((li) => {
    let first = li.firstChild;
    if (first instanceof HTMLParagraphElement) first = first.firstChild;
    if (!first || first.nodeType !== Node.TEXT_NODE) return;
    const m = /^\[([ xX])\](\s|$)/.exec(first.textContent ?? "");
    if (!m) return;
    first.textContent = (first.textContent ?? "").slice(m[0].length);
    const box = document.createElement("input");
    box.type = "checkbox";
    box.disabled = true;
    box.checked = m[1] !== " ";
    first.parentNode?.insertBefore(box, first);
    li.classList.add("task-list-item");
    li.parentElement?.classList.add("contains-task-list");
  });
}

/** Fenced code with a language Monaco knows is colored as in the editor. */
function highlightCode(el: HTMLElement) {
  el.querySelectorAll<HTMLElement>("pre > code[class*='language-']").forEach((code) => {
    const name = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1];
    const lang = name && languageByName(name);
    if (!lang) return;
    const src = code.textContent ?? "";
    // colorize escapes the text it returns.
    monaco.editor.colorize(src.replace(/\n$/, ""), lang, { tabSize: 4 }).then(
      (h) => {
        if (code.isConnected && code.textContent === src) code.innerHTML = h;
      },
      () => undefined,
    );
  });
}

function languageByName(name: string): string | null {
  const n = name.toLowerCase();
  for (const l of monaco.languages.getLanguages()) {
    if (l.id === n || l.aliases?.some((a) => a.toLowerCase() === n) || l.extensions?.some((e) => e.toLowerCase() === `.${n}`)) return l.id;
  }
  return null;
}
