import { DEFAULT_FILE, DEFAULT_FOLDER, FILE_EXTENSIONS, FILE_NAMES, FOLDER_NAMES, ICONS } from "./fileicons-map";

export { ROOT_FOLDER } from "./fileicons-map";

// Which JetBrains icon a file or folder gets, the way VS Code picks a file
// icon theme's icons. The SVGs are served from /fileicons (public/fileicons).

const BASE = "/fileicons/";

function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).toLowerCase();
}

/** The icon id for a file: by exact name, else by the longest known extension. */
export function fileIconId(path: string): string {
  const name = lastSegment(path);
  const byName = FILE_NAMES[name];
  if (byName) return byName;
  // From the first dot: "a.spec.ts" tries "spec.ts", then "ts".
  for (let i = name.indexOf("."); i !== -1; i = name.indexOf(".", i + 1)) {
    const id = FILE_EXTENSIONS[name.slice(i + 1)];
    if (id) return id;
  }
  return DEFAULT_FILE;
}

/** The icon id for a folder; a compacted "a/b" folder goes by its last part. */
export function folderIconId(path: string): string {
  return FOLDER_NAMES[lastSegment(path)] ?? DEFAULT_FOLDER;
}

/** The SVG URLs for an icon id, for light and dark mode (often the same). */
export function iconFiles(id: string): { light: string; dark: string } {
  const icon = ICONS[id] ?? ICONS[DEFAULT_FILE];
  const [light, dark] = typeof icon === "string" ? [icon, icon] : icon;
  return { light: BASE + light, dark: BASE + dark };
}
