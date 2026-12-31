import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

/** How far the pointer moves before a press becomes a drag rather than a click. */
const THRESHOLD = 5;
/** Kept clear between the lifted card and the page's edges, for its scale and shadow. */
const MARGIN = 8;
/** The page scrolls while the pointer is this close to its top or bottom, at up to MAX_SCROLL px a frame. */
const SCROLL_EDGE = 56;
const MAX_SCROLL = 16;
/** Cards making room, and the lifted card dropping into place. */
const MOVE = { duration: 320, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" };
const SETTLE = { duration: 260, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" };

/**
 * Reorders the cards of a grid by dragging, the way icons move on a phone's
 * home screen: the card lifts and follows the pointer, the others slide out
 * of its way at once, and on release it drops into the space they left. Esc
 * puts everything back.
 *
 * The grid's children carry data-root, and its parent is what scrolls. While
 * dragging, only the CSS `order` of the cards changes, so the browser lays
 * out exactly what a drop would give and React's elements stay where they are.
 */
export function useDragReorder(roots: string[], onReorder: (roots: string[]) => void) {
  const grid = useRef<HTMLDivElement>(null);
  const reorder = useRef(onReorder);
  reorder.current = onReorder;
  const abort = useRef<(() => void) | null>(null); // ends the current press or drag, putting the cards back

  // The list changed under the drag (a project added or removed), or the page went away.
  const key = roots.join("\n");
  useEffect(() => () => abort.current?.(), [key]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const card = target.closest<HTMLElement>("[data-root]");
    if (e.button !== 0 || !grid.current || !card || target.closest("button") || abort.current) return;
    const { pointerId, clientX, clientY } = e;
    const events = new AbortController();
    const on = <K extends keyof WindowEventMap>(type: K, fn: (ev: WindowEventMap[K]) => void) =>
      window.addEventListener(type, fn, { capture: true, signal: events.signal });
    const release = () => {
      events.abort();
      abort.current = null;
    };
    abort.current = release;

    let drag: Drag | null = null;
    on("pointermove", (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (!drag) {
        if (Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < THRESHOLD) return;
        card.setPointerCapture(pointerId); // keep following outside the window
        const d = (drag = startDrag(grid.current!, card, clientX, clientY));
        abort.current = () => {
          release();
          d.end(null);
          swallowClick(false);
        };
      }
      drag.move(ev.clientX, ev.clientY);
    });
    on("pointerup", (ev) => {
      if (ev.pointerId !== pointerId) return;
      release();
      if (!drag) return;
      swallowClick(true);
      drag.end((order) => flushSync(() => reorder.current(order)));
    });
    const cancel = () => abort.current?.();
    on("pointercancel", (ev) => ev.pointerId === pointerId && cancel());
    on("blur", (ev) => ev.target === window && cancel());
    on("keydown", (ev) => {
      if (!drag || ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    });
  };

  return { grid, onPointerDown };
}

/** Keeps the click that follows a drag from opening the card. */
function swallowClick(released: boolean) {
  const done = new AbortController();
  const options = { capture: true, signal: done.signal };
  const finish = () => window.setTimeout(() => done.abort());
  window.addEventListener("click", (e) => e.stopPropagation(), options);
  if (released) finish();
  else {
    // Cancelled with the button still down: the click comes when it is let go.
    window.addEventListener("pointerup", finish, options);
    window.addEventListener("pointerdown", () => done.abort(), options);
  }
}

interface Drag {
  move(x: number, y: number): void;
  /** Drops the card: commit gets the new order, if it changed; null puts everything back. */
  end(commit: ((roots: string[]) => void) | null): void;
}

/** The animation running on each card, so that the next one can take over from where it is. */
const running = new WeakMap<HTMLElement, Animation>();

function animate(el: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions, done?: () => void) {
  running.get(el)?.cancel();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) options = { ...options, duration: 0 };
  const a = el.animate(frames, options);
  a.onfinish = () => done?.();
  running.set(el, a);
}

/** Lifts the card, held at the point where the pointer was pressed: however fast it moved since, the card catches up. */
function startDrag(grid: HTMLElement, card: HTMLElement, startX: number, startY: number): Drag {
  const page = grid.parentElement!;
  const cards = [...grid.querySelectorAll<HTMLElement>(":scope > [data-root]")];
  const others = cards.filter((c) => c !== card);
  const pageHeight = page.scrollHeight; // before the lifted card can stretch it

  const box = card.getBoundingClientRect();
  const grabX = startX - box.left;
  const grabY = startY - box.top;
  running.get(card)?.cancel(); // still dropping from the last drag

  let order = cards;
  let x = startX;
  let y = startY;
  let dx = 0; // from the card's place in the grid to where it is drawn
  let dy = 0;
  let moved = true;
  let scrollTop = page.scrollTop;

  const applyOrder = (next: HTMLElement[]) => {
    order = next;
    next.forEach((c, i) => (c.style.order = String(i)));
  };

  /** Runs change, then slides the other cards from where they were to where it put them. */
  const slide = (change: () => boolean | void) => {
    const from = others.map((c) => c.getBoundingClientRect());
    if (change() === false) return;
    // Read every new place before starting any animation: one layout, not one per card.
    others.forEach((c) => {
      running.get(c)?.cancel();
      delete c.dataset.lifted; // it may have been settling from the last drag
    });
    const to = others.map((c) => c.getBoundingClientRect());
    others.forEach((c, i) => {
      const fx = from[i].left - to[i].left;
      const fy = from[i].top - to[i].top;
      if (Math.abs(fx) < 0.5 && Math.abs(fy) < 0.5) return;
      animate(c, [{ transform: `translate(${fx}px, ${fy}px)` }, { transform: "none" }], MOVE);
    });
  };

  /** Draws the card under the pointer, within the page. */
  const place = () => {
    const g = grid.getBoundingClientRect();
    const p = page.getBoundingClientRect();
    const top = p.top - page.scrollTop;
    const left = clamp(x - grabX, p.left + MARGIN, p.left + page.clientWidth - MARGIN - card.offsetWidth);
    const up = clamp(y - grabY, top + MARGIN, top + pageHeight - MARGIN - card.offsetHeight);
    dx = left - g.left - card.offsetLeft;
    dy = up - g.top - card.offsetTop;
    card.style.translate = `${dx}px ${dy}px`;
  };

  /** Gives the card the place nearest to it, if that isn't the one it has. */
  const makeRoom = () => {
    // Offsets ignore transforms: these are places in the grid, not where cards are mid-slide.
    const cx = card.offsetLeft + dx + card.offsetWidth / 2;
    const cy = card.offsetTop + dy + card.offsetHeight / 2;
    const distance = (c: HTMLElement) => ({
      row: Math.abs(c.offsetTop + c.offsetHeight / 2 - cy),
      inRow: Math.abs(c.offsetLeft + c.offsetWidth / 2 - cx),
    });
    type Distance = ReturnType<typeof distance>;
    // The row first, then the place in it: right of a last row that isn't full is the end of the list.
    const nearer = (a: Distance, b: Distance) => (Math.abs(a.row - b.row) > 1 ? a.row < b.row : a.inRow < b.inRow);
    const now = distance(card);
    let nearest = card;
    let best = now;
    for (const c of others) {
      const d = distance(c);
      if (nearer(d, best)) [nearest, best] = [c, d];
    }
    if (nearest === card) return;
    const before = order;
    const next = order.filter((c) => c !== card);
    next.splice(order.indexOf(nearest), 0, card);
    slide(() => {
      applyOrder(next);
      // Cards of different heights: taking that place may put it no nearer, and would flip back and forth.
      if (nearer(distance(card), now)) return;
      applyOrder(before);
      return false;
    });
    place(); // its own place moved
  };

  const update = () => {
    moved = false;
    place();
    makeRoom();
  };

  const autoScroll = () => {
    const p = page.getBoundingClientRect();
    const near = (gap: number) => (clamp(SCROLL_EDGE - gap, 0, SCROLL_EDGE) / SCROLL_EDGE) * MAX_SCROLL;
    const by = near(p.top + page.clientHeight - y) - near(y - p.top);
    if (by) page.scrollTop = clamp(page.scrollTop + by, 0, pageHeight - page.clientHeight);
    // Scrolled, by this or by the wheel: the card stays under the pointer.
    if (page.scrollTop !== scrollTop) {
      scrollTop = page.scrollTop;
      moved = true;
    }
  };

  let frame = 0;
  const tick = () => {
    autoScroll();
    if (moved) update();
    frame = requestAnimationFrame(tick);
  };

  applyOrder(cards);
  grid.dataset.dragging = "";
  card.dataset.lifted = "up";
  update();
  frame = requestAnimationFrame(tick);

  return {
    move(nx, ny) {
      x = nx;
      y = ny;
      moved = true;
    },
    end(commit) {
      cancelAnimationFrame(frame);
      if (commit && moved) update(); // a quick release, before the frame that would have drawn it
      const p = card.getBoundingClientRect();
      const cx = p.left + p.width / 2;
      const cy = p.top + p.height / 2;
      const changed = order.some((c, i) => c !== cards[i]);
      slide(() => {
        // React puts the elements in the new order as the CSS order goes: nothing jumps.
        if (commit && changed) commit(order.map((c) => c.dataset.root!));
        cards.forEach((c) => (c.style.order = ""));
        card.style.translate = "";
      });
      delete grid.dataset.dragging;
      card.dataset.lifted = "settling";
      const q = card.getBoundingClientRect();
      const from = `${cx - q.left - q.width / 2}px ${cy - q.top - q.height / 2}px`;
      animate(card, [{ translate: from }, { translate: "0px 0px" }], SETTLE, () => delete card.dataset.lifted);
    },
  };
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
