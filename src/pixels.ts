/**
 * Pixels for the serial panels: Kiosko hands them RGBA (4 bytes a pixel,
 * rows top to bottom), and they take 16-bit RGB565 words, in one byte order
 * or the other. Pure.
 *
 * RGB565 keeps the top 5 bits of red, the top 6 of green and the top 5 of
 * blue: red in bits 15–11 of the word, green in 10–5, blue in 4–0.
 */

/** A rectangle of a frame, in its pixels. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How a panel wants its pixels:
 *   - `rgb565le`: the word's low byte first (revision A, WeAct);
 *   - `rgb565be`: its high byte first (revision B);
 *   - `brg565be`: blue in bits 15–11, red in 10–6, green in 5–0, high byte
 *     first. One source says the WeAct 0.96″ wants this; the vendor's own
 *     app sends `rgb565le`. Offered as an option until a panel settles it.
 */
export type PixelOrder = 'rgb565le' | 'rgb565be' | 'brg565be';

/** The RGB565 word of 8-bit channels. */
export const rgb565 = (r: number, g: number, b: number): number => ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);

/** The "BRG565" word: blue 5 bits, red 5 bits, green 6 bits. */
export const brg565 = (r: number, g: number, b: number): number => ((b & 0xf8) << 8) | ((r & 0xf8) << 3) | (g >> 2);

/**
 * The pixels of `rect` of an RGBA picture `stride` bytes a row, as the panel
 * wants them, row by row. A pixel that isn't opaque is taken over black.
 */
export function packRect(rgba: Uint8Array, stride: number, rect: Rect, order: PixelOrder): Buffer {
  const out = Buffer.alloc(rect.w * rect.h * 2);
  let o = 0;
  const word = order === 'brg565be' ? brg565 : rgb565;
  const le = order === 'rgb565le';
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    let i = y * stride + rect.x * 4;
    for (let x = 0; x < rect.w; x++, i += 4) {
      const a = rgba[i + 3]!;
      let r = rgba[i]!, g = rgba[i + 1]!, b = rgba[i + 2]!;
      if (a !== 255) {
        r = (r * a + 127) / 255;
        g = (g * a + 127) / 255;
        b = (b * a + 127) / 255;
      }
      const v = word(r | 0, g | 0, b | 0);
      if (le) {
        out[o++] = v & 0xff;
        out[o++] = v >> 8;
      } else {
        out[o++] = v >> 8;
        out[o++] = v & 0xff;
      }
    }
  }
  return out;
}

/**
 * A frame placed on a panel of `width` × `height`: the frame itself when it
 * is that size, else a black picture of the panel's size with the part of
 * the frame that fits copied to its top-left corner. `exact` says which.
 */
export function onPanel(rgba: Uint8Array, frameW: number, frameH: number, stride: number, width: number, height: number): { pixels: Uint8Array; exact: boolean } {
  if (frameW === width && frameH === height && stride === width * 4) return { pixels: rgba, exact: true };
  const out = new Uint8Array(width * height * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  const w = Math.min(width, frameW), h = Math.min(height, frameH);
  for (let y = 0; y < h; y++) out.set(rgba.subarray(y * stride, y * stride + w * 4), y * width * 4);
  return { pixels: out, exact: false };
}

/** Copies `rect` of one RGBA picture into another of the same size. */
export function copyRect(from: Uint8Array, to: Uint8Array, width: number, rect: Rect): void {
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    const o = (y * width + rect.x) * 4;
    to.set(from.subarray(o, o + rect.w * 4), o);
  }
}
