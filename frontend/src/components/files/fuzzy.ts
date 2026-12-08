/**
 * Fuzzy matching of file paths for Go to File: the query's characters must
 * appear in order; matches in the file name, at word starts and in runs
 * score higher.
 */

export interface FuzzyMatch {
  path: string;
  score: number;
  /** Indexes into path of the matched characters. */
  positions: number[];
}

const SEPARATORS = "/\\_-. ";

function isBoundary(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1];
  if (SEPARATORS.includes(prev)) return true;
  const c = text[i];
  // camelCase hump
  return c >= "A" && c <= "Z" && prev >= "a" && prev <= "z";
}

/**
 * Matches query (lower-cased, no spaces) against text starting at offset.
 * Greedy, but each character prefers a word-start occurrence when one comes
 * before the next character's first possible position.
 */
function matchIn(text: string, lower: string, query: string, offset: number): { score: number; positions: number[] } | null {
  const positions: number[] = [];
  let score = 0;
  let from = offset;
  for (let qi = 0; qi < query.length; qi++) {
    const ch = query[qi];
    let at = lower.indexOf(ch, from);
    if (at < 0) return null;
    // Prefer a boundary occurrence of this char if the previous char didn't
    // just match right before (keep runs together).
    const prevPos = positions.length ? positions[positions.length - 1] : -2;
    if (at !== prevPos + 1 && !isBoundary(text, at)) {
      for (let j = at + 1; j < lower.length; j++) {
        if (lower[j] === ch && isBoundary(text, j)) {
          // Only jump if the rest of the query still fits after it.
          if (fits(lower, query, qi + 1, j + 1)) at = j;
          break;
        }
      }
    }
    positions.push(at);
    score += 1;
    if (at === prevPos + 1) score += 5;
    if (isBoundary(text, at)) score += 8;
    if (positions.length > 1) score -= Math.min(5, (at - prevPos - 1) * 0.2);
    from = at + 1;
  }
  return { score, positions };
}

function fits(lower: string, query: string, qi: number, from: number): boolean {
  for (; qi < query.length; qi++) {
    const at = lower.indexOf(query[qi], from);
    if (at < 0) return false;
    from = at + 1;
  }
  return true;
}

export function fuzzyMatch(query: string, path: string): FuzzyMatch | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { path, score: 0, positions: [] };
  const lower = path.toLowerCase();
  const slash = path.lastIndexOf("/");
  const nameStart = slash + 1;
  // A query without "/" first tries the file name alone.
  if (!q.includes("/")) {
    const m = matchIn(path, lower, q, nameStart);
    if (m) {
      let score = m.score + 20;
      if (lower.startsWith(q, nameStart)) score += 15;
      if (lower.length - nameStart === q.length) score += 10;
      return { path, score: score - path.length * 0.02, positions: m.positions };
    }
  }
  const m = matchIn(path, lower, q, 0);
  if (!m) return null;
  return { path, score: m.score - path.length * 0.02, positions: m.positions };
}

/** The best matches of query among paths, best first. */
export function fuzzyFilter(query: string, paths: string[], limit = 200): FuzzyMatch[] {
  const out: FuzzyMatch[] = [];
  for (const p of paths) {
    const m = fuzzyMatch(query, p);
    if (m) out.push(m);
  }
  out.sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  return out.slice(0, limit);
}

/** "foo.go:12" → { query: "foo.go", line: 12 }. */
export function splitLineSuffix(q: string): { query: string; line?: number } {
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(q.trim());
  if (m && m[1]) return { query: m[1], line: Number(m[2]) };
  return { query: q.trim() };
}
