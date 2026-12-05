/**
 * WeAct Studio Display FS V1 (3.5″ and 0.96″, USB serial 1a86:fe0c), from
 * the vendor's published protocol table (v1.1). Commands as bytes, no I/O.
 *
 * A command is its code, its parameters and the end byte 0x0A; 16-bit
 * values are little-endian, end coordinates inclusive. Reads are the code
 * with bit 7 set; the answer is the same head byte, the data and 0x0A. The
 * command names in comments are the vendor's.
 */
import type { Rect } from '../pixels.ts';

export const END = 0x0a;

export const CODE = {
  setOrientation: 0x02,
  setBrightness: 0x03,
  full: 0x04,
  setBitmap: 0x05,
  readSystemVersion: 0xc2,
} as const;

const le16 = (v: number): number[] => [v & 255, (v >> 8) & 255];

/** SET_ORIENTATION: 0 portrait, 1 portrait upside down, 2 landscape, 3 landscape upside down. */
export const setOrientation = (o: 0 | 1 | 2 | 3): Buffer => Buffer.from([CODE.setOrientation, o, END]);

/** SET_BRIGHTNESS: 0–255, reached over `fadeMs` (0–5000). */
export function setBrightness(level: number, fadeMs = 0): Buffer {
  const b = Math.max(0, Math.min(255, Math.round(level)));
  return Buffer.from([CODE.setBrightness, b, ...le16(Math.max(0, Math.min(5000, Math.round(fadeMs)))), END]);
}

/** Brightness 0–100 % on the panel's 0–255. */
export const brightnessPercent = (percent: number, fadeMs = 0): Buffer => setBrightness((Math.max(0, Math.min(100, percent)) * 255) / 100, fadeMs);

const corners = (r: Rect): number[] => [...le16(r.x), ...le16(r.y), ...le16(r.x + r.w - 1), ...le16(r.y + r.h - 1)];

/** FULL: fills a rectangle with one RGB565 colour. */
export const full = (r: Rect, color565: number): Buffer => Buffer.from([CODE.full, ...corners(r), ...le16(color565), END]);

/** SET_BITMAP: its pixels (RGB565 little-endian, row by row) must follow within 500 ms. */
export const bitmapHeader = (r: Rect): Buffer => Buffer.from([CODE.setBitmap, ...corners(r), END]);

/** READ_SYSTEM_VERSION. */
export const readVersion = (): Buffer => Buffer.from([CODE.readSystemVersion, END]);

/**
 * The text of the first answer with head byte `head` in what came back (up
 * to its 0x0A), printable ASCII only; null when there is none. Other
 * answers in between (a humidity report) are skipped.
 */
export function parseText(reply: Uint8Array, head: number): string | null {
  for (let i = 0; i < reply.length; i++) {
    if (reply[i] !== head) continue;
    const end = reply.indexOf(END, i + 1);
    if (end < 0) return null;
    const s = Buffer.from(reply.subarray(i + 1, end)).toString('latin1').replace(/\0+$/, '').trim();
    if (/^[\x20-\x7e]+$/.test(s)) return s;
  }
  return null;
}
