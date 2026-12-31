import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRepoChanged } from "../../api";
import { showContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { WORKTREE } from "../RevisionDiff";
import { showHistory } from "../history/store";
import { copyText, joinPath, reveal, revealLabel, revLabel } from "./dialogs";
import { mediaKind, mediaUrl } from "./media";
import type { ViewerTab } from "./store";

interface Props {
  root: string;
  tab: ViewerTab;
}

interface Info {
  status: number;
  size: number | null;
  modified: string | null;
}

/** Asks for the file's status and size, without its content. */
async function headInfo(url: string): Promise<Info> {
  try {
    const r = await fetch(url, { method: "HEAD", cache: "no-store" });
    const len = r.headers.get("Content-Length");
    return { status: r.status, size: len ? Number(len) : null, modified: r.headers.get("Last-Modified") };
  } catch {
    return { status: 0, size: null, modified: null };
  }
}

/**
 * The file on disk (or at a revision) reloads when it changed: a change
 * elsewhere in the project leaves a playing video alone.
 */
function useMediaSource(root: string, rev: string, path: string, outer: number) {
  const [version, setVersion] = useState(0);
  const [info, setInfo] = useState<Info | null>(null);
  const last = useRef<Info | null>(null);
  const check = async (reload: boolean) => {
    const next = await headInfo(mediaUrl(root, rev, path));
    const prev = last.current;
    last.current = next;
    setInfo(next);
    if (reload && prev && (prev.status !== next.status || prev.size !== next.size || prev.modified !== next.modified)) setVersion((v) => v + 1);
  };
  useEffect(() => {
    last.current = null;
    setInfo(null);
    check(false);
  }, [root, rev, path]); // eslint-disable-line react-hooks/exhaustive-deps
  useRepoChanged(root, () => {
    if (rev === WORKTREE) check(true);
  });
  useEffect(() => {
    if (outer) check(true);
  }, [outer]); // eslint-disable-line react-hooks/exhaustive-deps
  return { url: mediaUrl(root, rev, path, version), info };
}

export function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Images, PDFs, audio and video: what the text viewer can't show. */
export function MediaViewer({ root, tab }: Props) {
  const rev = tab.rev || WORKTREE;
  const isWorktree = rev === WORKTREE;

  const menu = (e: React.MouseEvent) => {
    // Media elements have their own menus (playback speed, save…); keep ours for the rest.
    if (e.target instanceof HTMLVideoElement || e.target instanceof HTMLAudioElement) return;
    const items: (MenuItem | false)[] = [
      { label: "Show History", onClick: () => showHistory(root, tab.path) },
      { separator: true },
      { label: "Copy Path", onClick: () => copyText(joinPath(root, tab.path), "Path copied") },
      { label: "Copy Relative Path", onClick: () => copyText(tab.path, "Path copied") },
      isWorktree && { label: revealLabel, onClick: () => reveal(root, tab.path) },
    ];
    showContextMenu(e, items);
  };

  return (
    <div className="hf-viewer" onContextMenu={menu}>
      <MediaPane root={root} rev={rev} path={tab.path} />
    </div>
  );
}

interface PaneProps {
  root: string;
  /** WORKTREE or a revision. */
  rev: string;
  path: string;
  /** Bump to load the file again. */
  version?: number;
}

/** One media file, with its type and size above it: the viewer's, or one side of a comparison. */
export function MediaPane({ root, rev, path, version = 0 }: PaneProps) {
  const isWorktree = rev === WORKTREE;
  const kind = mediaKind(path);
  const { url, info } = useMediaSource(root, rev, path, version);
  const ext = path.slice(path.lastIndexOf(".") + 1).toUpperCase();

  const note =
    !info || info.status === 0
      ? info
        ? "Can't read the file"
        : "Loading…"
      : info.status === 404
        ? isWorktree
          ? "The file was deleted"
          : `The file does not exist at ${revLabel(rev)}`
        : info.status >= 400
          ? "Can't show this file (too large or outside the project)"
          : null;

  const meta = [ext, info?.size != null ? formatSize(info.size) : null].filter(Boolean).join(" · ");

  if (note) {
    return (
      <div className="hf-viewer-body">
        <div className="diff-placeholder">{note}</div>
      </div>
    );
  }
  if (kind === "image" || kind === "svg") return <ImageView url={url} meta={meta} />;
  if (kind === "pdf") {
    return (
      <div className="hf-viewer-body">
        {/* The webview's own PDF viewer: pages, zoom, search. */}
        <iframe className="hf-media-frame" src={url} title={path} />
      </div>
    );
  }
  if (kind === "audio") {
    return (
      <div className="hf-viewer-body hf-media-center">
        <div className="hf-media-audio">
          <div className="muted small">{meta}</div>
          <audio src={url} controls preload="metadata" />
        </div>
      </div>
    );
  }
  return (
    <MediaBar meta={meta}>
      <video className="hf-media-video" src={url} controls preload="metadata" />
    </MediaBar>
  );
}

export interface MediaSide {
  rev: string;
  path: string;
  /** Above the side; by default "Current version" or the revision. */
  label?: string;
}

/**
 * Two versions of an image, PDF, audio or video file side by side, as in
 * GoLand's diff of binary files. A missing side (file added or deleted) says so.
 */
export function MediaDiff({ root, left, right, version }: { root: string; left: MediaSide | string; right: MediaSide | string; version?: number }) {
  const side = (s: MediaSide | string) =>
    typeof s === "string" ? (
      <div className="hf-media-side">
        <div className="hf-media-side-title small muted">&nbsp;</div>
        <div className="hf-viewer-body">
          <div className="diff-placeholder">{s}</div>
        </div>
      </div>
    ) : (
      <div className="hf-media-side">
        <div className="hf-media-side-title small" title={s.path}>
          {s.label ?? (s.rev === WORKTREE ? "Current version" : revLabel(s.rev))} <span className="muted">{s.path}</span>
        </div>
        <MediaPane root={root} rev={s.rev} path={s.path} version={version} />
      </div>
    );
  return (
    <div className="hf-media-diff">
      {side(left)}
      <div className="hf-media-diff-sep" />
      {side(right)}
    </div>
  );
}

function MediaBar({ meta, extra, children }: { meta: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      <div className="hf-media-bar small">
        <span className="muted">{meta}</span>
        <span className="spacer" />
        {extra}
      </div>
      <div className="hf-viewer-body hf-media-center">{children}</div>
    </>
  );
}

const STEPS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];

/** An image on a checkerboard: fit to the pane (never enlarged), or zoomed. */
export function ImageView({ url, meta }: { url: string; meta?: string }) {
  const pane = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [paneSize, setPaneSize] = useState({ w: 0, h: 0 });
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const el = pane.current;
    if (!el) return;
    const measure = () => setPaneSize({ w: el.clientWidth, h: el.clientHeight });
    measure(); // the first frame is fitted already
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => setFailed(false), [url]);

  const PAD = 24;
  const fitScale = natural && natural.w > 0 && natural.h > 0 ? Math.min(1, (paneSize.w - PAD * 2) / natural.w, (paneSize.h - PAD * 2) / natural.h) : 1;
  const scale = zoom === "fit" ? Math.max(0.01, fitScale) : zoom;

  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? STEPS.find((s) => s > scale + 1e-6) : [...STEPS].reverse().find((s) => s < scale - 1e-6);
    if (next) setZoom(next);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  // ⌘/Ctrl + wheel and trackpad pinch zoom.
  useEffect(() => {
    const el = pane.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      stepRef.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const sized = natural && natural.w > 0 && natural.h > 0;
  const style: React.CSSProperties = !natural
    ? // Until it has loaded its size is unknown: drawn now, it would show at full size, then shrink.
      { visibility: "hidden", position: "absolute" }
    : sized
      ? { width: natural.w * scale, height: natural.h * scale, imageRendering: scale >= 2 ? "pixelated" : "auto" }
      : // An SVG without a size of its own fills the pane.
        { width: `calc(100% - ${PAD * 2}px)` };
  const info = [meta, sized ? `${natural.w}×${natural.h}` : null].filter(Boolean).join(" · ");

  return (
    <MediaBar
      meta={info}
      extra={
        <span className="hf-zoom">
          <button className="icon-btn" title="Zoom Out" onClick={() => step(-1)} disabled={scale <= STEPS[0]}>
            −
          </button>
          <button className="link small hf-zoom-label" title="Actual Size" onClick={() => setZoom(1)}>
            {Math.round(scale * 100)}%
          </button>
          <button className="icon-btn" title="Zoom In" onClick={() => step(1)} disabled={scale >= STEPS[STEPS.length - 1]}>
            +
          </button>
          <button className={`link small ${zoom === "fit" ? "hf-zoom-current" : ""}`} title="Fit to Window" onClick={() => setZoom("fit")}>
            Fit
          </button>
        </span>
      }
    >
      <div ref={pane} className={`hf-image-pane ${zoom === "fit" ? "fit" : ""}`}>
        {failed ? (
          <div className="diff-placeholder">Can't display this image</div>
        ) : (
          <img
            className="hf-image"
            src={url}
            alt=""
            draggable={false}
            style={style}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
            onDoubleClick={() => setZoom(zoom === "fit" ? 1 : "fit")}
          />
        )}
      </div>
    </MediaBar>
  );
}
