import { fileIconId, folderIconId, iconFiles, ROOT_FOLDER } from "../fileicons";

// File and folder icons by type, from the JetBrains New UI icon set (see
// fileicons-map.ts).

function TypeIcon({ id, size }: { id: string; size: number }) {
  const { light, dark } = iconFiles(id);
  return (
    <picture className="type-icon">
      {dark !== light && <source srcSet={dark} media="(prefers-color-scheme: dark)" />}
      <img src={light} width={size} height={size} alt="" draggable={false} />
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
