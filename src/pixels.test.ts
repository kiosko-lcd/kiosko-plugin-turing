import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brg565, copyRect, onPanel, packRect, rgb565 } from './pixels.ts';
import { bounds, clip, dirtyRects } from './rects.ts';

/** An RGBA picture of `w` × `h` filled with one colour. */
const fill = (w: number, h: number, c: [number, number, number, number] = [0, 0, 0, 255]) => {
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < out.length; i += 4) out.set(c, i);
  return out;
};
const set = (px: Uint8Array, w: number, x: number, y: number, c: [number, number, number, number]) => px.set(c, (y * w + x) * 4);

test('RGB565: top 5/6/5 bits; little-endian is the low byte first', () => {
  assert.equal(rgb565(255, 0, 0), 0xf800);
  assert.equal(rgb565(0, 255, 0), 0x07e0);
  assert.equal(rgb565(0, 0, 255), 0x001f);
  assert.equal(rgb565(255, 255, 255), 0xffff);
  assert.equal(rgb565(0x12, 0x34, 0x56), (0x12 >> 3 << 11) | (0x34 >> 2 << 5) | (0x56 >> 3));
  const px = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual([...packRect(px, 16, { x: 0, y: 0, w: 4, h: 1 }, 'rgb565le')], [0x00, 0xf8, 0xe0, 0x07, 0x1f, 0x00, 0xff, 0xff]);
  assert.deepEqual([...packRect(px, 16, { x: 0, y: 0, w: 4, h: 1 }, 'rgb565be')], [0xf8, 0x00, 0x07, 0xe0, 0x00, 0x1f, 0xff, 0xff]);
  // The other packing one source gives the WeAct 0.96″: blue, red, green; high byte first.
  assert.equal(brg565(255, 0, 0), 0x07c0);
  assert.equal(brg565(0, 255, 0), 0x003f);
  assert.equal(brg565(0, 0, 255), 0xf800);
  assert.deepEqual([...packRect(px, 16, { x: 0, y: 0, w: 2, h: 1 }, 'brg565be')], [0x07, 0xc0, 0x00, 0x3f]);
});

test('packRect: the rectangle\'s pixels row by row; not opaque is taken over black', () => {
  const w = 4, h = 3;
  const px = fill(w, h);
  set(px, w, 1, 1, [255, 255, 255, 255]);
  set(px, w, 2, 1, [255, 255, 255, 255]);
  set(px, w, 1, 2, [255, 255, 255, 0]);
  const out = packRect(px, w * 4, { x: 1, y: 1, w: 2, h: 2 }, 'rgb565le');
  assert.deepEqual([...out], [0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]);
});

test('onPanel: the frame itself at the panel\'s size; else what fits, on black', () => {
  const a = fill(4, 2, [9, 9, 9, 255]);
  assert.equal(onPanel(a, 4, 2, 16, 4, 2).pixels, a);
  const big = onPanel(a, 4, 2, 16, 3, 3);
  assert.equal(big.exact, false);
  assert.deepEqual([...big.pixels.subarray(0, 12)], [9, 9, 9, 255, 9, 9, 9, 255, 9, 9, 9, 255]);
  assert.deepEqual([...big.pixels.subarray(24, 28)], [0, 0, 0, 255], 'the row the frame lacks is black');
  const to = fill(4, 2);
  copyRect(a, to, 4, { x: 1, y: 1, w: 2, h: 1 });
  assert.deepEqual([...to.subarray(16, 32)], [0, 0, 0, 255, 9, 9, 9, 255, 9, 9, 9, 255, 0, 0, 0, 255]);
});

test('dirty rectangles: far-apart changes are two bands, close ones one, nothing none', () => {
  const w = 100, h = 100;
  const before = fill(w, h);
  const after = fill(w, h);
  assert.deepEqual(dirtyRects(before, after, w, h, null, { overheadPx: 50 }), []);
  // A clock top-left and a number bottom-right.
  for (let y = 2; y < 8; y++) for (let x = 3; x < 20; x++) set(after, w, x, y, [255, 255, 255, 255]);
  for (let y = 90; y < 95; y++) for (let x = 70; x < 98; x++) set(after, w, x, y, [255, 0, 0, 255]);
  const rects = dirtyRects(before, after, w, h, null, { overheadPx: 50 });
  assert.deepEqual(rects, [{ x: 3, y: 2, w: 17, h: 6 }, { x: 70, y: 90, w: 28, h: 5 }]);
  // Kiosko's box around both narrows the search but finds the same.
  assert.deepEqual(dirtyRects(before, after, w, h, { x: 3, y: 2, w: 95, h: 93 }, { overheadPx: 50 }), rects);
  // A dear overhead (a panel that pauses after each one): one band.
  assert.deepEqual(dirtyRects(before, after, w, h, null, { overheadPx: 1_000_000 }), [{ x: 3, y: 2, w: 95, h: 93 }]);
  // Too many: the box around them.
  assert.deepEqual(dirtyRects(before, after, w, h, null, { overheadPx: 0, maxRects: 1 }), [bounds(rects)]);
  // Whole 32-pixel columns (64 bytes of RGB565 a row).
  assert.deepEqual(dirtyRects(before, after, w, h, null, { overheadPx: 50, alignX: 32 }), [{ x: 0, y: 2, w: 32, h: 6 }, { x: 64, y: 90, w: 36, h: 5 }]);
});

test('dirty rectangles: rows of a band that didn\'t change are kept when that is cheaper', () => {
  const w = 40, h = 40;
  const before = fill(w, h);
  const after = fill(w, h);
  // Two lines of text one row apart: the empty row between costs less than a second command.
  for (let x = 5; x < 15; x++) {
    set(after, w, x, 10, [1, 2, 3, 255]);
    set(after, w, x, 12, [1, 2, 3, 255]);
  }
  assert.deepEqual(dirtyRects(before, after, w, h, null, { overheadPx: 20 }), [{ x: 5, y: 10, w: 10, h: 3 }]);
  assert.deepEqual(dirtyRects(before, after, w, h, null, { overheadPx: 0 }), [{ x: 5, y: 10, w: 10, h: 1 }, { x: 5, y: 12, w: 10, h: 1 }]);
  // Only inside the box it is told to look in.
  assert.deepEqual(dirtyRects(before, after, w, h, { x: 0, y: 11, w: 40, h: 29 }, { overheadPx: 0 }), [{ x: 5, y: 12, w: 10, h: 1 }]);
});

test('clip and bounds', () => {
  assert.deepEqual(clip({ x: -5, y: 2, w: 10, h: 100 }, 20, 20), { x: 0, y: 2, w: 5, h: 18 });
  assert.equal(clip({ x: 30, y: 0, w: 5, h: 5 }, 20, 20), null);
  assert.deepEqual(bounds([{ x: 1, y: 2, w: 3, h: 4 }, { x: 10, y: 0, w: 1, h: 1 }]), { x: 1, y: 0, w: 10, h: 6 });
});
