/**
 * Revision A: the Turing 3.5″ and the UsbMonitor / UsbPCMonitor look-alikes
 * (USB serial, 1a86:5722). Commands as bytes, no I/O.
 *
 * A command is 6 bytes: a 40-bit big-endian number made of four 10-bit
 * fields, x (top), y, ex, ey, then the command code. Coordinates go up to
 * 1023. A rectangle is drawn by its header followed by exactly its pixels,
 * RGB565 little-endian, row by row; the end coordinates are inclusive.
 *
 * The firmware takes a command from the start of a USB transfer: each one
 * goes as a write of its own, drained before the next (the panel code sees
 * to that).
 */
import type { Rect } from '../pixels.ts';

export const CODE = {
  handshake: 0x45,
  screenOff: 0x6c,
  screenOn: 0x6d,
  brightness: 0x6e,
  orientation: 0x79,
  draw: 0xc5,
} as const;

/** The orientations the panel knows; the plugin only uses portrait (Kiosko turns the picture itself). */
export const PORTRAIT = 0;

const MAX = 1023;

/** A 6-byte command with its four coordinates. */
export function command(code: number, x = 0, y = 0, ex = 0, ey = 0): Buffer {
  for (const v of [x, y, ex, ey]) if (!Number.isInteger(v) || v < 0 || v > MAX) throw new Error(`revision A coordinates are 0-${MAX}: ${v}`);
  const out = Buffer.alloc(6);
  // x[9:2] | x[1:0] y[9:4] | y[3:0] ex[9:6] | ex[5:0] ey[9:8] | ey[7:0] | code
  out[0] = x >> 2;
  out[1] = ((x & 3) << 6) | (y >> 4);
  out[2] = ((y & 15) << 4) | (ex >> 6);
  out[3] = ((ex & 63) << 2) | (ey >> 8);
  out[4] = ey & 255;
  out[5] = code;
  return out;
}

/** Six times 0x45, as they are (not packed). */
export const handshake = (): Buffer => Buffer.alloc(6, CODE.handshake);

/**
 * What the handshake's answer says: the UsbMonitor units answer six equal
 * bytes with their size (1: 3.5″, 2: 5″, 3: 7″); the genuine Turing 3.5″
 * says nothing, so silence is a 3.5″ too. Anything else: not revision A.
 */
export function parseHandshake(reply: Uint8Array): { model: '3.5' | '5' | '7'; silent: boolean } | null {
  if (reply.length === 0) return { model: '3.5', silent: true };
  const first = reply[0]!;
  if (reply.length < 6 || !reply.subarray(0, 6).every((b) => b === first)) return null;
  const model = ({ 1: '3.5', 2: '5', 3: '7' } as const)[first as 1 | 2 | 3];
  return model ? { model, silent: false } : null;
}

/** Brightness 0–100 %: the panel's own scale is inverted, 0 brightest and 255 darkest. */
export function brightness(percent: number): Buffer {
  const p = Math.max(0, Math.min(100, percent));
  return command(CODE.brightness, 255 - Math.round((p * 255) / 100));
}

export const screenOn = (): Buffer => command(CODE.screenOn);
export const screenOff = (): Buffer => command(CODE.screenOff);

/**
 * Sets the orientation (0 portrait, 1 portrait upside down, 2 landscape, 3
 * landscape upside down) and the picture's size after it: 11 bytes, the
 * last four the width and height, big-endian.
 */
export function orientation(o: 0 | 1 | 2 | 3, width: number, height: number): Buffer {
  const out = Buffer.alloc(11);
  out[5] = CODE.orientation;
  out[6] = 100 + o;
  out.writeUInt16BE(width, 7);
  out.writeUInt16BE(height, 9);
  return out;
}

/** The header of a rectangle; its pixels follow. */
export const drawHeader = (r: Rect): Buffer => command(CODE.draw, r.x, r.y, r.x + r.w - 1, r.y + r.h - 1);
