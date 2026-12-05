import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REV_A_MODELS, REV_B_SIZE, TURZX_MODELS, WEACT_MODELS } from '../models.ts';
import { FakeSerial, FakeTurzx, RevAFirmware, RevBFirmware, WeActFirmware, expected565, pictureFrame, rgbaFrame, type Firmware } from '../test-helpers.ts';
import { SerialLink } from '../transport/serial.ts';
import type { PanelError } from '../transport/transport.ts';
import { UsbBulk } from '../transport/usb.ts';
import { CHUNK_BYTES, RevAPanel, RevBPanel, WeActPanel } from './raw.ts';
import { TurzxPanel } from './turzx.ts';

const en = (l: unknown) => (typeof l === 'string' ? l : ((l as { en?: string } | null)?.en ?? ''));
const model88 = TURZX_MODELS.find((m) => m.id === '8.8')!;

async function turzx(o: { playing?: number; stopPlayback?: boolean; toJpeg?: (png: Buffer, max: number) => Promise<Buffer> } = {}) {
  const dev = new FakeTurzx({ pid: 0x0088 });
  dev.playing = o.playing ?? 0;
  const link = await UsbBulk.open(dev, { iface: 0, platform: 'linux' });
  const panel = new TurzxPanel(link, { model: model88, where: '1cbe:0088 on 3-7', drainMs: 1, stopPlayback: o.stopPlayback ?? true, ...(o.toJpeg ? { toJpeg: o.toJpeg } : {}), now: () => new Date(2026, 11, 5, 0, 0, 1, 500) });
  return { dev, panel };
}

/* ---------- Turing USB ---------- */

test('Turing USB: hello first, then the panel’s own slideshow stopped and waited for; its firmware on the card', async () => {
  const { dev, panel } = await turzx({ playing: 2 });
  await panel.start();
  assert.deepEqual(dev.commands(), [10, 111, 112, 112, 112]);
  assert.deepEqual(dev.bad, []);
  assert.equal(panel.firmware, 'turzx_0001_0015');
  assert.equal(panel.description, 'Turing 8.8″ (1cbe:0088 on 3-7, firmware turzx_0001_0015)');
  assert.equal(dev.got[0]!.header.readUInt32LE(4), 1500, 'ms since local midnight');
  const quiet = await turzx({ stopPlayback: false });
  await quiet.panel.start();
  assert.deepEqual(quiet.dev.commands(), [10], 'nothing but hello when told not to');
});

test('Turing USB: a PNG of the panel’s size is command 102 with its length big-endian, the picture in the same write', async () => {
  const { dev, panel } = await turzx();
  await panel.start();
  const f = pictureFrame('png', 480, 1920, 1, 70_000);
  assert.equal(await panel.show(f), null);
  const c = dev.got.at(-1)!;
  assert.equal(c.cmd, 102);
  assert.equal(c.header.readUInt32BE(8), 70_000);
  assert.ok(c.data.equals(f.data));
  await panel.show(pictureFrame('jpeg', 480, 1920, 2, 30_000));
  assert.equal(dev.got.at(-1)!.cmd, 101);
  assert.equal(dev.got.at(-1)!.header.readUInt32BE(8), 30_000);
  await panel.brightness(37);
  assert.deepEqual([dev.got.at(-1)!.cmd, dev.got.at(-1)!.header[8]], [14, 37]);
  await panel.refresh();
  assert.equal(dev.got.at(-1)!.cmd, 101, 'the last picture again');
  assert.ok(dev.got.at(-1)!.data.equals(dev.got.at(-3)!.data));
});

test('Turing USB: what follows an answer is read away before the next command', async () => {
  const { dev, panel } = await turzx();
  dev.extra = 3;
  await panel.start();
  await panel.show(pictureFrame('png', 480, 1920, 1));
  await panel.brightness(50);
  assert.deepEqual(dev.commands(), [10, 111, 112, 102, 14], 'every answer matched its command');
});

test('Turing USB: a frame of another size isn’t sent, and says which size to make the screen', async () => {
  const { dev, panel } = await turzx();
  await panel.start();
  const n = dev.got.length;
  await assert.rejects(panel.show(pictureFrame('png', 1920, 480, 1)), (e: PanelError) => e.trouble === 'size' && !e.fatal && /480×1920, or 1920×480 turned 90° or 270°/.test(en(e.hint)));
  assert.equal(dev.got.length, n);
  await assert.rejects(panel.show(rgbaFrame(480, 1920, 2, () => [0, 0, 0])), (e: PanelError) => e.trouble === 'refused');
});

test('Turing USB: a PNG over 1 MB goes as a JPEG and says so; a JPEG over it is refused', async () => {
  const seen: number[] = [];
  const { dev, panel } = await turzx({ toJpeg: async (png, max) => (seen.push(png.length, max), Buffer.alloc(400_000, 0xff)) });
  await panel.start();
  const note = await panel.show(pictureFrame('png', 480, 1920, 1, 1_200_000));
  assert.deepEqual(seen, [1_200_000, 1_000_000]);
  assert.equal(dev.got.at(-1)!.cmd, 101);
  assert.equal(dev.got.at(-1)!.data.length, 400_000);
  assert.match(en(note), /PNG is over the panel's 1000 KB: sent as JPEG/);
  await assert.rejects(panel.show(pictureFrame('jpeg', 480, 1920, 2, 1_000_001)), (e: PanelError) => e.trouble === 'refused' && !e.fatal);
});

test('Turing USB: a panel that says no refuses the frame and keeps the link; silence or an answer out of step drops it', async () => {
  const { dev, panel } = await turzx();
  await panel.start();
  dev.pictureStatus = 1;
  await assert.rejects(panel.show(pictureFrame('png', 480, 1920, 1)), (e: PanelError) => e.trouble === 'refused' && !e.fatal);
  dev.pictureStatus = 200;
  dev.echo = 99;
  await assert.rejects(panel.brightness(10), (e: PanelError) => e.trouble === 'protocol' && e.fatal);
  dev.echo = null;
  dev.silent = true;
  await assert.rejects(panel.brightness(10), (e: PanelError) => e.trouble === 'timeout' && e.fatal);
});

/* ---------- the serial panels ---------- */

async function serialPanel(fw: Firmware) {
  const mod = new FakeSerial([{ path: '/dev/ttyACM0', vendorId: '1a86', productId: '5722', firmware: fw }]);
  const link = await SerialLink.open(mod, '/dev/ttyACM0', { platform: 'linux' });
  return { mod, link, port: () => mod.opened[0]! };
}

/** A picture of stripes, and one with a few things changed. */
const stripes = (w: number, h: number, seq: number, changed?: { x: number; y: number; w: number; h: number } | null) => rgbaFrame(w, h, seq, (x, y) => [x * 7, y, (x + y) * 3], changed);
const edited = (w: number, h: number, seq: number, changed: { x: number; y: number; w: number; h: number } | null) =>
  rgbaFrame(
    w,
    h,
    seq,
    (x, y) => {
      if (x >= 10 && x < 30 && y >= 5 && y < 9) return [255, 255, 255];
      if (x >= 200 && x < 204 && y >= 400 && y < 402) return [255, 0, 0];
      return [x * 7, y, (x + y) * 3];
    },
    changed,
  );

test('revision A: hello, on, backlight inverted, portrait; the first frame whole, then only what changed, each command a write of its own', async () => {
  const fw = new RevAFirmware({ hello: Buffer.alloc(6, 0x01) });
  const { link, port } = await serialPanel(fw);
  const panel = await RevAPanel.open(link, { models: REV_A_MODELS, chosen: 'auto', where: '/dev/ttyACM0', brightness: 25 });
  assert.equal(panel.note, null);
  assert.deepEqual(fw.log, ['handshake', 'on', 'brightness 191', 'orientation 0 320x480']);
  const f1 = stripes(320, 480, 1, null);
  await panel.show(f1);
  assert.deepEqual(fw.draws(), ['draw 0,0 320x480']);
  assert.deepEqual(fw.fb, expected565(f1.data, 320, 480, 'rgb565le'));
  // Kiosko's box covers both changes; only two small bands go.
  const f2 = edited(320, 480, 2, { x: 10, y: 5, w: 194, h: 397 });
  await panel.show(f2);
  assert.deepEqual(fw.draws().slice(1), ['draw 10,5 20x4', 'draw 200,400 4x2']);
  assert.deepEqual(fw.fb, expected565(f2.data, 320, 480, 'rgb565le'));
  assert.deepEqual(fw.errors, []);
  assert.ok(port().writes.every((w) => w.length <= CHUNK_BYTES), 'pixels in chunks');
  // The same picture again: nothing to send.
  await panel.show(edited(320, 480, 3, null));
  assert.equal(fw.draws().length, 3);
});

test('revision A: the size the panel says, or the one chosen with a note; the genuine 3.5″ says nothing', async () => {
  const five = new RevAFirmware({ width: 480, height: 800, hello: Buffer.alloc(6, 0x02) });
  const a = await RevAPanel.open((await serialPanel(five)).link, { models: REV_A_MODELS, chosen: 'auto', where: 'p', brightness: 50 });
  assert.deepEqual([a.width, a.height], [480, 800]);
  const b = await RevAPanel.open((await serialPanel(new RevAFirmware({ hello: Buffer.alloc(6, 0x02) }))).link, { models: REV_A_MODELS, chosen: '3.5', where: 'p', brightness: 50 });
  assert.deepEqual([b.width, b.height], [320, 480]);
  assert.match(en(b.note), /says it is a UsbMonitor 5″; using Turing \/ UsbMonitor 3.5″ as chosen/);
  const silent = new RevAFirmware({ hello: null });
  const c = await RevAPanel.open((await serialPanel(silent)).link, { models: REV_A_MODELS, chosen: 'auto', where: 'p', brightness: 50 });
  assert.deepEqual([c.width, c.height, c.note], [320, 480, null]);
  const odd = new RevAFirmware({ hello: Buffer.from([1, 2, 3, 4, 5, 6]) });
  await assert.rejects(RevAPanel.open((await serialPanel(odd)).link, { models: REV_A_MODELS, chosen: 'auto', where: 'p', brightness: 50 }), (e: PanelError) => e.trouble === 'protocol' && /revision B/.test(en(e.hint)));
  assert.deepEqual(odd.log, ['handshake'], 'nothing else sent');
});

test('revision A: after a failure the panel’s picture is forgotten, and the next frame goes whole', async () => {
  const fw = new RevAFirmware();
  const { link, port } = await serialPanel(fw);
  const panel = await RevAPanel.open(link, { models: REV_A_MODELS, chosen: 'auto', where: 'p', brightness: 50 });
  await panel.show(stripes(320, 480, 1, null));
  port().unplug();
  await assert.rejects(panel.show(edited(320, 480, 2, { x: 0, y: 0, w: 320, h: 480 })), (e: PanelError) => e.trouble === 'gone');
  const plan = panel.plan(edited(320, 480, 3, { x: 10, y: 5, w: 20, h: 4 }));
  assert.deepEqual(plan.rects, [{ x: 0, y: 0, w: 320, h: 480 }]);
});

test('raw panels: a frame of another size is cut to fit and says so; the rest of the panel black', async () => {
  const fw = new RevAFirmware();
  const { link } = await serialPanel(fw);
  const panel = await RevAPanel.open(link, { models: REV_A_MODELS, chosen: 'auto', where: 'p', brightness: 50 });
  const f = stripes(480, 320, 1, null);
  const note = await panel.show(f);
  assert.match(en(note), /frames are 480×320 and this panel is 320×480: the part that fits is shown/);
  assert.equal(fw.fb[0], expected565(f.data, 480, 320, 'rgb565le')[0]);
  assert.equal(fw.fb[479 * 320], 0, 'below the frame: black');
});

test('revision B: the framed answer is needed; the variant decides the backlight and the LEDs; RGB565 big-endian with a pause after each rectangle', async () => {
  const fw = new RevBFirmware({ variant: 0x12 });
  const { link } = await serialPanel(fw);
  const panel = await RevBPanel.open(link, { size: REV_B_SIZE, where: 'p', brightness: 50, led: [255, 128, 0] });
  assert.deepEqual(fw.log, ['handshake', 'brightness 128', 'led 255,128,0', 'led 255,128,0', 'orientation 0']);
  assert.match(panel.description, /flagship/);
  const f = stripes(320, 480, 1, null);
  const t0 = Date.now();
  await panel.show(f);
  assert.ok(Date.now() - t0 >= 45, 'paused after the bitmap');
  assert.deepEqual(fw.fb, expected565(f.data, 320, 480, 'rgb565be'));
  assert.deepEqual(fw.errors, []);

  const onOff = new RevBFirmware({ variant: 0x01 });
  const p2 = await RevBPanel.open((await serialPanel(onOff)).link, { size: REV_B_SIZE, where: 'p', brightness: 30, led: [1, 2, 3] });
  await p2.brightness(0);
  assert.deepEqual(onOff.log, ['handshake', 'brightness 0', 'orientation 0', 'brightness 1'], 'on/off only, no LEDs on a rev. B');

  const unknown = new RevBFirmware({ variant: 0x33 });
  await RevBPanel.open((await serialPanel(unknown)).link, { size: REV_B_SIZE, where: 'p', brightness: 30, led: null });
  assert.deepEqual(unknown.log, ['handshake', 'orientation 0'], 'a variant nobody described: its backlight left alone');

  const none = new RevBFirmware({ variant: null });
  await assert.rejects(RevBPanel.open((await serialPanel(none)).link, { size: REV_B_SIZE, where: 'p', brightness: 30, led: null }), (e: PanelError) => e.trouble === 'protocol' && /revision A/.test(en(e.hint)));
  assert.deepEqual(none.log, ['handshake'], 'nothing else sent');
});

test('WeAct: version, portrait, backlight with a fade; big rectangles as strips; the 0.96″ in either packing', async () => {
  const fw = new WeActFirmware();
  const { link, port } = await serialPanel(fw);
  const panel = await WeActPanel.open(link, { size: WEACT_MODELS[0]!, where: 'p', brightness: 100, order: 'rgb565le' });
  assert.equal(panel.version, 'V1.0.0.0');
  assert.deepEqual(fw.log, ['version?', 'orientation 0', 'brightness 255 fade 300']);
  const f = stripes(320, 480, 1, null);
  await panel.show(f);
  // 320 × 2 bytes a row: 51 rows fit in 32 KB.
  assert.equal(fw.draws()[0], 'draw 0,0 320x51');
  assert.equal(fw.draws().length, Math.ceil(480 / 51));
  assert.deepEqual(fw.fb, expected565(f.data, 320, 480, 'rgb565le'));
  assert.deepEqual(fw.errors, []);
  assert.ok(port().writes.every((w) => w.length <= CHUNK_BYTES));

  const small = new WeActFirmware({ width: 80, height: 160, order: 'brg565be' });
  const p2 = await WeActPanel.open((await serialPanel(small)).link, { size: WEACT_MODELS[1]!, where: 'p', brightness: 50, order: 'brg565be' });
  const g = rgbaFrame(80, 160, 1, (x) => (x < 40 ? [255, 0, 0] : [0, 0, 255]));
  await p2.show(g);
  assert.deepEqual(small.fb, expected565(g.data, 80, 160, 'brg565be'));
  assert.equal(small.fb[0], 0x07c0, 'red in bits 10–6');
});
