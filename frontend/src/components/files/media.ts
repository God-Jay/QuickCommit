// Images, PDFs, audio and video of a project, which the webview loads from
// the app's /qc-media route (mediaserver.go). Keep the extensions in step
// with mediaTypes in internal/git/media.go.

export type MediaKind = "image" | "svg" | "pdf" | "audio" | "video";

const KINDS: Record<string, MediaKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  svg: "svg",
  pdf: "pdf",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  oga: "audio",
  m4a: "audio",
  aac: "audio",
  flac: "audio",
  mp4: "video",
  m4v: "video",
  mov: "video",
  webm: "video",
  ogv: "video",
};

/** What kind of media a file is, by extension, or null for other files. */
export function mediaKind(path: string): MediaKind | null {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  return (m && KINDS[m[1].toLowerCase()]) || null;
}

/** Images, PDFs, audio, video: shown as media, also in diffs. SVG is text (with a preview). */
export function isBinaryMedia(path: string) {
  const k = mediaKind(path);
  return k !== null && k !== "svg";
}

/** The URL of a project file at rev (WORKTREE for the file on disk); v forces a reload. */
export function mediaUrl(root: string, rev: string, path: string, v?: number) {
  const q = new URLSearchParams({ root, rev, path });
  if (v) q.set("v", String(v));
  return `/qc-media?${q}`;
}
