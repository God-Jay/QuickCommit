/**
 * Single-line inputs here take names, refs, paths and searches, which macOS
 * must not "correct" (e.g. capitalizing a tag name: v0.1 → V0.1). Turns off
 * autocorrection, automatic capitalization and spellcheck on each text input
 * as it gets focus, unless the input sets the attribute itself. Textareas
 * (commit messages) are left alone.
 */
const TEXT_TYPES = new Set(["", "text", "search", "url", "email"]);

export function installPlainInputs() {
  document.addEventListener(
    "focusin",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement) || !TEXT_TYPES.has(el.getAttribute("type") ?? "")) return;
      for (const [name, value] of [
        ["autocorrect", "off"],
        ["autocapitalize", "off"],
        ["spellcheck", "false"],
      ]) {
        if (!el.hasAttribute(name)) el.setAttribute(name, value);
      }
    },
    true,
  );
}
