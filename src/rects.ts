/**
 * Which rectangles to redraw on a serial panel. Kiosko says what changed as
 * one box around everything (`DeviceFrame.changed`): a clock in one corner
 * and a number in the other make a box of the whole screen, and on a panel
 * that takes two seconds for a full frame that is the difference between a
 * clock that ticks and one that lags. So the box is looked at again against
 * what the panel shows, row by row, and cut into bands. Pure.
 *
 * Each band costs its pixels plus a fixed overhead (the command, the wait
 * for it to drain, a pause some panels need): a row joins the band above
 * when the bigger band costs less than starting a new one.
 */
import type { Rect } from './pixels.ts';

export interface DirtyOptions {
  /** What starting a new rectangle costs, in pixels' worth of time. */
  overheadPx: number;
  /** More rectangles than this: one box around all of them. */
  maxRects?: number;
  /**
   * Widen every rectangle to multiples of this many pixels across (clipped
   * to the picture), for panels that want whole USB packets per row.
   */
  alignX?: number;
}

/** Where two RGBA rows of `width` differ, from `x0` to `x1` (exclusive), as [first, last] pixels, or null. */
function rowSpan(a: Uint8Array, b: Uint8Array, row: number, x0: number, x1: number): [number, number] | null {
  let first = -1;
  for (let x = x0, i = row + x0 * 4; x < x1; x++, i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      first = x;
      break;
    }
  if (first < 0) return null;
  let last = first;
  for (let x = x1 - 1, i = row + x * 4; x > first; x--, i -= 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      last = x;
      break;
    }
  return [first, last];
}

/**
 * The rectangles that turn `before` into `after` (RGBA pictures of the same
 * size), looking only inside `within` (all of it when null). Empty when
 * nothing differs.
 */
export function dirtyRects(before: Uint8Array, after: Uint8Array, width: number, height: number, within: Rect | null, o: DirtyOptions): Rect[] {
  const box = clip(within ?? { x: 0, y: 0, w: width, h: height }, width, height);
  if (!box) return [];
  const out: Rect[] = [];
  // The band being built: rows top..bottom (inclusive), columns left..right.
  let cur: { top: number; bottom: number; left: number; right: number } | null = null;
  const area = (c: { top: number; bottom: number; left: number; right: number }) => (c.bottom - c.top + 1) * (c.right - c.left + 1);
  const close = () => {
    if (cur) out.push({ x: cur.left, y: cur.top, w: cur.right - cur.left + 1, h: cur.bottom - cur.top + 1 });
    cur = null;
  };
  for (let y = box.y; y < box.y + box.h; y++) {
    const span = rowSpan(before, after, y * width * 4, box.x, box.x + box.w);
    if (!span) continue;
    const [l, r] = span;
    if (cur) {
      const c: { top: number; bottom: number; left: number; right: number } = cur;
      const joined = { top: c.top, bottom: y, left: Math.min(c.left, l), right: Math.max(c.right, r) };
      // Joining costs the bigger band (rows between included); apart, this row and a new overhead.
      if (area(joined) <= area(c) + (r - l + 1) + o.overheadPx) cur = joined;
      else {
        close();
        cur = { top: y, bottom: y, left: l, right: r };
      }
    } else cur = { top: y, bottom: y, left: l, right: r };
  }
  close();
  let rects = out;
  if (o.maxRects && rects.length > o.maxRects) rects = [bounds(rects)];
  if (o.alignX && o.alignX > 1) rects = rects.map((r) => alignX(r, o.alignX!, width));
  return rects;
}

/** The box around some rectangles. */
export function bounds(rects: readonly Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x)), y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w)), y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A rectangle inside the picture, or null when nothing of it is. */
export function clip(r: Rect, width: number, height: number): Rect | null {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y);
  const x1 = Math.min(width, r.x + r.w), y1 = Math.min(height, r.y + r.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function alignX(r: Rect, n: number, width: number): Rect {
  const x0 = Math.floor(r.x / n) * n;
  const x1 = Math.min(width, Math.ceil((r.x + r.w) / n) * n);
  return { ...r, x: x0, w: x1 - x0 };
}
