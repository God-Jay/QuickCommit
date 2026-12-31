// Markdown to safe HTML for the preview. Raw HTML in the file is allowed, as
// on GitHub (READMEs center logos with it), and the result goes through
// DOMPurify: a file in a repository is untrusted, and script in this window
// could call the app's Go services.
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: true, linkify: true });

// Each block carries the 0-based source line it starts at (for scroll sync),
// and headings get GitHub's ids so "#section" links work.
md.core.ruler.push("qc_lines_and_ids", (state) => {
  const used = new Map<string, number>();
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.map && t.nesting !== -1 && t.type !== "inline") t.attrSet("data-line", String(t.map[0]));
    if (t.type === "heading_open") {
      const text = (tokens[i + 1]?.children ?? [])
        .filter((c) => c.type === "text" || c.type === "code_inline")
        .map((c) => c.content)
        .join("");
      t.attrSet("id", HEADING_ID_PREFIX + uniqueSlug(text, used));
    }
  }
});

/** As on GitHub: ids like "images" would be dropped by DOMPurify, as they shadow document.images. */
export const HEADING_ID_PREFIX = "user-content-";

/** GitHub's heading anchors: lower case, punctuation dropped, spaces to "-", "-1"… for repeats. */
function uniqueSlug(text: string, used: Map<string, number>) {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
  const n = used.get(base) ?? 0;
  used.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

const purify = DOMPurify(window);
// Relative image sources are files of the repository: keep them out of src
// (they would resolve against the app's own pages) and let the preview point
// them at the file (see MarkdownPreview).
purify.addHook("afterSanitizeAttributes", (node) => {
  if (!(node instanceof Element)) return;
  if (node.tagName === "IMG") {
    const src = node.getAttribute("src");
    if (src && !isExternal(src)) {
      node.setAttribute("data-repo-src", src);
      node.removeAttribute("src");
    }
  }
  if (node.tagName === "IMG" || node.tagName === "SOURCE") {
    const set = node.getAttribute("srcset");
    if (set && set.split(",").some((s) => !isExternal(s.trim()))) {
      if (node.tagName === "SOURCE") node.remove();
      else node.removeAttribute("srcset");
    }
  }
});

const PURIFY_OPTIONS = {
  // Styles could lay the preview over the rest of the window; forms and
  // inputs have nothing to do in a read-only preview.
  FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "option"],
  FORBID_ATTR: ["style"],
};

export function renderMarkdown(text: string): string {
  return purify.sanitize(md.render(text), PURIFY_OPTIONS) as string;
}

/** http(s), mailto, data… anything with a scheme, or protocol-relative. */
export function isExternal(url: string) {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//");
}

/**
 * The repository path a relative link or image in file `from` points to, or
 * null if it leaves the repository. "/x" is from the repository root, as on GitHub.
 */
export function resolveRepoPath(from: string, url: string): string | null {
  let p = url.replace(/[?#].*$/, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep it as written
  }
  if (!p) return null;
  const parts = p.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length > 0 ? parts.join("/") : null;
}
