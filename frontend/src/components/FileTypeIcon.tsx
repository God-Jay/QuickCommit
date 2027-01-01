import { fileIconId, folderIconId, iconFiles, ROOT_FOLDER } from "../fileicons";
import { useDark } from "../theme";

// File and folder icons by type, from the JetBrains New UI icon set (see
// fileicons-map.ts).

function TypeIcon({ id, size }: { id: string; size: number }) {
  const { light, dark } = iconFiles(id);
  const isDark = useDark();
  return (
    <picture className="type-icon">
      <img src={isDark ? dark : light} width={size} height={size} alt="" draggable={false} />
    </picture>
  );
}

/** A file's type icon; path may be just the name. */
export function FileIcon({ path, size = 16 }: { path: string; size?: number }) {
  return <TypeIcon id={fileIconId(path)} size={size} />;
}

/** A folder's icon; root is a project's top folder. */
export function FolderIcon({ path, root = false, size = 16 }: { path: string; root?: boolean; size?: number }) {
  return <TypeIcon id={root ? ROOT_FOLDER : folderIconId(path)} size={size} />;
}
