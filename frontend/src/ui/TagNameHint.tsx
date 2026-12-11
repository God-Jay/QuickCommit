/**
 * Warns about a tag name that starts with a capital V and a digit (V1.2):
 * often an input method capitalizing v1.2. Tag names are case-sensitive, so
 * tooling that looks for v* tags (release workflows) won't see it.
 */
export function TagNameHint({ name, onFix }: { name: string; onFix: (fixed: string) => void }) {
  const trimmed = name.trim();
  if (!/^V\d/.test(trimmed)) return null;
  const fixed = `v${trimmed.slice(1)}`;
  return (
    <p className="warn-text small">
      Starts with a capital V. Tag names are case-sensitive, and version tags usually start with a lowercase v.{" "}
      <button className="link" type="button" onClick={() => onFix(fixed)}>
        Use '{fixed}'
      </button>
    </p>
  );
}
