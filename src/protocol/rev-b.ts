/**
 * Revision B: the XuanFang 3.5″, plain and "flagship" (the one with a lit
 * backplate), USB serial 1a86:5722 like revision A. Commands as bytes, no I/O.
 *
 * A command is 10 bytes: its code, 8 parameter bytes (zero when unused) and
 * the code again. Rectangles take big-endian 16-bit corners, the end ones
 * inclusive, and their pixels follow in RGB565 big-endian.
 */
import type { Rect } from '../pixels.ts';

export const CODE = {
  handshake: 0xca,
  orientation: 0xcb,
  draw: 0xcc,
  led: 0xcd,
  brightness: 0xce,
} as const;

export function command(code: number, params: readonly number[] = []): Buffer {
  if (params.length > 8) throw new Error('revision B commands carry 8 bytes at most');
  const out = Buffer.alloc(10);
  out[0] = code;
  params.forEach((p, i) => (out[1 + i] = p & 255));
  out[9] = code;
  return out;
}

/** `CA 'HELLO' 00 00 00 CA`. */
export const handshake = (): Buffer => command(CODE.handshake, [...Buffer.from('HELLO', 'ascii')]);

export interface Variant {
  /** The byte the panel answers with: 0x01, 0x02, 0x11 or 0x12. */
  code: number;
  /** Backplate LEDs (the flagship). */
  leds: boolean;
  /** Brightness in 256 steps; else only on and off. */
  levels: boolean;
}

const VARIANTS: Record<number, Variant> = {
  0x01: { code: 0x01, leds: false, levels: false },
  0x02: { code: 0x02, leds: true, levels: false },
  0x11: { code: 0x11, leds: false, levels: true },
  0x12: { code: 0x12, leds: true, levels: true },
};

/**
 * The handshake's answer, `CA 'HELLO' 0A vv 00 CA`, anywhere in what came
 * back: which variant it is. `unknown` for an answer of the right shape with
 * a variant byte nobody has described; null when there is no such answer.
 */
export function parseHandshake(reply: Uint8Array): Variant | { code: number; unknown: true } | null {
  for (let i = 0; i + 10 <= reply.length; i++) {
    if (reply[i] !== 0xca || reply[i + 9] !== 0xca) continue;
    if (Buffer.from(reply.subarray(i + 1, i + 6)).toString('latin1') !== 'HELLO' || reply[i + 6] !== 0x0a) continue;
    const code = reply[i + 7]!;
    return VARIANTS[code] ?? { code, unknown: true };
  }
  return null;
}

/** 0: portrait (rows), 1: landscape (columns). The plugin only uses portrait. */
export const orientation = (landscape: boolean): Buffer => command(CODE.orientation, [landscape ? 1 : 0]);

export const drawHeader = (r: Rect): Buffer => {
  const x1 = r.x + r.w - 1, y1 = r.y + r.h - 1;
  return command(CODE.draw, [r.x >> 8, r.x, r.y >> 8, r.y, x1 >> 8, x1, y1 >> 8, y1]);
};

export const led = (r: number, g: number, b: number): Buffer => command(CODE.led, [r, g, b]);

/**
 * Brightness 0–100 % for a variant: 0–255 on the ones with levels; on the
 * others 0 is full brightness and 1 is off, so anything above 0 % is on.
 */
export function brightness(variant: Variant, percent: number): Buffer {
  const p = Math.max(0, Math.min(100, percent));
  if (variant.levels) return command(CODE.brightness, [Math.round((p * 255) / 100)]);
  return command(CODE.brightness, [p > 0 ? 0 : 1]);
}
