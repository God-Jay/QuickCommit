// JSON for the trimmed Monaco build. Monaco only registers JSON through its
// JSON language service (a worker plus IntelliSense, validation and so on),
// which this app leaves out; basic-languages has no JSON grammar. This adds
// the same pieces the service would, minus the worker: the language id,
// Monaco's own main-thread JSON tokenizer (so the colours match), the bracket
// configuration, and folding by { } and [ ] from a single linear scan.
import { languages, type editor } from "monaco-editor/editor/editor.api";
import { createTokenizationSupport } from "monaco-editor/languages/features/json/tokenization";

const ID = "json";

languages.register({
  id: ID,
  extensions: [".json", ".jsonc", ".bowerrc", ".jshintrc", ".jscsrc", ".eslintrc", ".babelrc", ".har"],
  aliases: ["JSON", "json"],
  mimetypes: ["application/json"],
});

// true: also colour // and /* */ comments, as tsconfig.json and the like use them.
languages.setTokensProvider(ID, createTokenizationSupport(true));

languages.setLanguageConfiguration(ID, {
  wordPattern: /(-?\d*\.\d\w*)|([^[{\]}:",\s]+)/g,
  comments: { lineComment: "//", blockComment: ["/*", "*/"] },
  brackets: [
    ["{", "}"],
    ["[", "]"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}", notIn: ["string"] },
    { open: "[", close: "]", notIn: ["string"] },
    { open: '"', close: '"', notIn: ["string"] },
  ],
});

languages.registerFoldingRangeProvider(ID, {
  provideFoldingRanges: (model) => jsonFoldingRanges(model),
});

const NL = 10, QUOTE = 34, BACKSLASH = 92, SLASH = 47, STAR = 42;
const OPEN_BRACE = 123, CLOSE_BRACE = 125, OPEN_BRACKET = 91, CLOSE_BRACKET = 93;

/**
 * One range per object or array that spans lines, from the line of its
 * opening bracket to the line before its closing one, so the closing bracket
 * stays visible when folded (as in VS Code). When several brackets open on
 * one line ("a": { "b": {), the outer one wins, so the fold hides them all.
 * Brackets inside strings and comments are skipped; an unmatched closing
 * bracket is ignored.
 */
function jsonFoldingRanges(model: editor.ITextModel): languages.FoldingRange[] {
  const text = model.getValue();
  const len = text.length;
  const ends = new Map<number, number>(); // start line -> end line
  const open: { line: number; ch: number }[] = [];
  let line = 1;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c === NL) {
      line++;
    } else if (c === QUOTE) {
      // A JSON string can't hold a raw line break; stop at one so a stray
      // quote can't swallow the rest of the file.
      for (i++; i < len; i++) {
        const s = text.charCodeAt(i);
        if (s === BACKSLASH) i++;
        else if (s === QUOTE) break;
        else if (s === NL) {
          line++;
          break;
        }
      }
    } else if (c === SLASH && text.charCodeAt(i + 1) === SLASH) {
      const end = text.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else if (c === SLASH && text.charCodeAt(i + 1) === STAR) {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? len : end + 2;
      for (let j = i + 2; j < stop; j++) if (text.charCodeAt(j) === NL) line++;
      i = stop - 1;
    } else if (c === OPEN_BRACE || c === OPEN_BRACKET) {
      open.push({ line, ch: c });
    } else if (c === CLOSE_BRACE || c === CLOSE_BRACKET) {
      const want = c === CLOSE_BRACE ? OPEN_BRACE : OPEN_BRACKET;
      if (open.length && open[open.length - 1].ch === want) {
        const start = open.pop()!.line;
        // An outer bracket closes after the inner ones, so it overwrites them.
        if (line - 1 > start) ends.set(start, line - 1);
      }
    }
  }
  return Array.from(ends, ([start, end]) => ({ start, end }));
}
