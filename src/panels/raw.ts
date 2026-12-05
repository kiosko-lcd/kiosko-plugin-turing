/**
 * The serial panels, which take rectangles of raw pixels: revision A, revision
 * B and WeAct. Kiosko gives them RGBA frames already turned to the panel's
 * native portrait; the panel is always set to portrait, and only what
 * changed is sent (rects.ts), as RGB565 in the panel's byte order.
 *
 * What is on the panel is kept here (`shown`), so the rectangles are cut
 * against what the panel really shows. After anything goes wrong it is
 * forgotten, and the next frame is drawn whole: a short rectangle leaves the
 * panel counting pixels that never come, and only a full frame (or a
 * replug) brings it back in step.
 */
import type { DeviceFrame, Localized } from '@kiosko/sdk';
import { copyRect, onPanel, packRect, type PixelOrder, type Rect } from '../pixels.ts';
import { dirtyRects } from '../rects.ts';
import * as A from '../protocol/rev-a.ts';
import * as B from '../protocol/rev-b.ts';
import * as W from '../protocol/weact.ts';
import type { PanelSize } from '../models.ts';
import { PanelError, sleep, type Transport } from '../transport/transport.ts';
import type { Panel } from './panel.ts';

/** Pixel data goes in writes of this size, each drained before the next (backpressure; the panel NAKs until it has room). */
export const CHUNK_BYTES = 4096;

export interface RawTuning {
  order: PixelOrder;
  /** What a rectangle costs besides its pixels, in pixels' worth of time (rects.ts). */
  overheadPx: number;
  /** A pause after each rectangle's pixels (ms). */
  pauseMs: number;
  /** Rectangles bigger than this many bytes go as horizontal strips, each a command of its own. 0: never. */
  maxRectBytes: number;
  /** More rectangles than this in one frame: one box around them all. */
  maxRects: number;
}

export abstract class RawPanel implements Panel {
  readonly width: number;
  readonly height: number;
  abstract readonly description: string;
  note: Localized | null = null;
  protected readonly t: Transport;
  protected readonly tuning: RawTuning;
  /** What the panel shows (RGBA, its size), or null when that isn't known. */
  private shown: Uint8Array | null = null;

  constructor(t: Transport, size: { width: number; height: number }, tuning: RawTuning) {
    this.t = t;
    this.width = size.width;
    this.height = size.height;
    this.tuning = tuning;
  }

  abstract brightness(percent: number): Promise<void>;
  /** Sends one rectangle: its command, then its pixels. */
  protected abstract drawRect(header: Buffer, pixels: Buffer): Promise<void>;
  protected abstract header(r: Rect): Buffer;

  /** The rectangles this frame needs (none when the panel shows it already). */
  plan(frame: DeviceFrame): { pixels: Uint8Array; rects: Rect[]; exact: boolean } {
    if (frame.format !== 'rgba') throw new PanelError(`serial panels take raw RGBA frames, not ${frame.format}`, 'refused');
    const { pixels, exact } = onPanel(frame.data, frame.width, frame.height, frame.stride || frame.width * 4, this.width, this.height);
    const all: Rect = { x: 0, y: 0, w: this.width, h: this.height };
    if (!this.shown) return { pixels, rects: [all], exact };
    // Kiosko's box is measured against the frame it handed over last, which is what the panel shows as long as
    // nothing failed (else `shown` was forgotten): only looked at inside it.
    const within = exact && frame.changed ? frame.changed : null;
    const rects = dirtyRects(this.shown, pixels, this.width, this.height, within, { overheadPx: this.tuning.overheadPx, maxRects: this.tuning.maxRects });
    return { pixels, rects, exact };
  }

  async show(frame: DeviceFrame): Promise<Localized | null> {
    const { pixels, rects, exact } = this.plan(frame);
    let note: Localized | null = null;
    if (!exact) {
      note = {
        en: `frames are ${frame.width}×${frame.height} and this panel is ${this.width}×${this.height}: the part that fits is shown. Make the screen ${this.width}×${this.height}, or ${this.height}×${this.width} turned 90° or 270°`,
        es: `los fotogramas son de ${frame.width}×${frame.height} y esta pantalla de ${this.width}×${this.height}: se muestra lo que cabe. Pon la pantalla a ${this.width}×${this.height}, o a ${this.height}×${this.width} girada 90° o 270°`,
      };
    }
    try {
      for (const r of rects) for (const strip of this.strips(r)) await this.drawRect(this.header(strip), packRect(pixels, this.width * 4, strip, this.tuning.order));
    } catch (err) {
      this.shown = null;
      throw err;
    }
    if (!this.shown) this.shown = Uint8Array.from(pixels);
    else for (const r of rects) copyRect(pixels, this.shown, this.width, r);
    return note;
  }

  /** A rectangle as strips of at most `maxRectBytes`. */
  private strips(r: Rect): Rect[] {
    const max = this.tuning.maxRectBytes;
    if (!max || r.w * r.h * 2 <= max) return [r];
    const rows = Math.max(1, Math.floor(max / (r.w * 2)));
    const out: Rect[] = [];
    for (let y = r.y; y < r.y + r.h; y += rows) out.push({ x: r.x, y, w: r.w, h: Math.min(rows, r.y + r.h - y) });
    return out;
  }

  /** Writes pixel data in drained chunks. */
  protected async pixels(data: Buffer): Promise<void> {
    for (let o = 0; o < data.length; o += CHUNK_BYTES) await this.t.write(data.subarray(o, o + CHUNK_BYTES));
  }

  close(): Promise<void> {
    return this.t.close();
  }
}

/* ---------- revision A ---------- */

export class RevAPanel extends RawPanel {
  readonly description: string;

  /** Opened through `RevAPanel.open`, which asks the panel first. */
  private constructor(t: Transport, size: PanelSize, where: string) {
    super(t, size, { order: 'rgb565le', overheadPx: 256, pauseMs: 0, maxRectBytes: 0, maxRects: 24 });
    this.description = `${size.name} (${where})`;
  }

  /**
   * Says hello (six 0x45; the UsbMonitor units answer their size, the
   * genuine Turing 3.5″ nothing), turns the screen on, sets the backlight
   * and portrait. No reset: it makes the panel reboot and come back under
   * another port name, and on some units it ignores drawing afterwards.
   */
  static async open(t: Transport, o: { models: readonly PanelSize[]; chosen: string; where: string; brightness: number }): Promise<RevAPanel> {
    await t.discardInput();
    await t.write(A.handshake());
    const reply = await t.read(6, 1000);
    await sleep(20);
    await t.discardInput();
    const hs = A.parseHandshake(reply);
    if (!hs) {
      throw new PanelError(`unexpected answer to the revision A handshake (${Buffer.from(reply).toString('hex')})`, 'protocol', {
        hint: { en: 'this may not be a revision A panel: if its serial number is 2017-2-25, use the revision B screen', es: 'puede que no sea una pantalla de revisión A: si su número de serie es 2017-2-25, usa la pantalla de revisión B' },
      });
    }
    const said = o.models.find((m) => m.id === hs.model)!;
    const chosen = o.chosen === 'auto' ? said : (o.models.find((m) => m.id === o.chosen) ?? said);
    const note: Localized | null =
      chosen !== said && !hs.silent
        ? { en: `the panel says it is a ${said.name}; using ${chosen.name} as chosen`, es: `la pantalla dice que es una ${said.name}; se usa ${chosen.name}, como se eligió` }
        : null;
    const panel = new RevAPanel(t, chosen, o.where);
    panel.note = note;
    await t.write(A.screenOn());
    await panel.brightness(o.brightness);
    await t.write(A.orientation(A.PORTRAIT, chosen.width, chosen.height));
    return panel;
  }

  async brightness(percent: number): Promise<void> {
    await this.t.write(A.brightness(percent));
  }

  protected header(r: Rect): Buffer {
    return A.drawHeader(r);
  }

  protected async drawRect(header: Buffer, pixels: Buffer): Promise<void> {
    await this.t.write(header);
    await this.pixels(pixels);
    if (this.tuning.pauseMs) await sleep(this.tuning.pauseMs);
  }
}

/* ---------- revision B ---------- */

export class RevBPanel extends RawPanel {
  readonly description: string;
  readonly variant: B.Variant | { code: number; unknown: true };

  private constructor(t: Transport, size: PanelSize, where: string, variant: B.Variant | { code: number; unknown: true }) {
    // 50 ms after each bitmap: the panel answers nothing, and the pause makes for far fewer garbled pictures.
    // That makes every rectangle dear: few, big ones.
    super(t, size, { order: 'rgb565be', overheadPx: 4000, pauseMs: 50, maxRectBytes: 0, maxRects: 8 });
    this.variant = variant;
    const kind = 'unknown' in variant ? `variant 0x${variant.code.toString(16)}` : variant.leds ? 'flagship' : 'rev. B';
    this.description = `${size.name} ${kind} (${where})`;
  }

  /**
   * Says hello (`CA 'HELLO' … CA`) and needs its framed answer, which says
   * the variant: without it this is not a revision B, and nothing else is
   * sent. Then the backlight, the backplate LEDs (flagship only, and only
   * when asked) and portrait.
   */
  static async open(t: Transport, o: { size: PanelSize; where: string; brightness: number; led: [number, number, number] | null }): Promise<RevBPanel> {
    await t.discardInput();
    await t.write(B.handshake());
    const reply = await t.read(10, 1000);
    await sleep(20);
    await t.discardInput();
    const variant = B.parseHandshake(reply);
    if (!variant) {
      throw new PanelError(`no answer to the revision B handshake${reply.length ? ` (${Buffer.from(reply).toString('hex')})` : ''}`, 'protocol', {
        hint: { en: 'this may not be a revision B panel: if its serial number starts with USB35INCHIPS, use the revision A screen', es: 'puede que no sea una pantalla de revisión B: si su número de serie empieza por USB35INCHIPS, usa la pantalla de revisión A' },
      });
    }
    const panel = new RevBPanel(t, o.size, o.where, variant);
    await panel.brightness(o.brightness);
    if (o.led && !('unknown' in variant) && variant.leds) {
      // Sent twice: one report says the first one sometimes changes only one of the LEDs.
      await t.write(B.led(...o.led));
      await t.write(B.led(...o.led));
    }
    await t.write(B.orientation(false));
    return panel;
  }

  /** A variant nobody has described: its brightness byte could mean either thing, so it is left alone. */
  async brightness(percent: number): Promise<void> {
    if ('unknown' in this.variant) return;
    await this.t.write(B.brightness(this.variant, percent));
  }

  protected header(r: Rect): Buffer {
    return B.drawHeader(r);
  }

  protected async drawRect(header: Buffer, pixels: Buffer): Promise<void> {
    await this.t.write(header);
    await this.pixels(pixels);
    await sleep(this.tuning.pauseMs);
  }
}

/* ---------- WeAct Display FS V1 ---------- */

export class WeActPanel extends RawPanel {
  readonly description: string;
  version: string | null = null;

  private constructor(t: Transport, size: PanelSize, where: string, order: PixelOrder, version: string | null) {
    // The panel gives up on a bitmap whose pixels don't come within 500 ms: big rectangles go as strips of 32 KB.
    super(t, size, { order, overheadPx: 1024, pauseMs: 5, maxRectBytes: 32 * 1024, maxRects: 24 });
    this.version = version;
    this.description = `${size.name} (${where}${version ? `, firmware ${version}` : ''})`;
  }

  /** Asks for its version (only to show it), then portrait and the backlight. */
  static async open(t: Transport, o: { size: PanelSize; where: string; brightness: number; order: PixelOrder }): Promise<WeActPanel> {
    await t.discardInput();
    await t.write(W.readVersion());
    const version = W.parseText(await t.read(64, 300), W.CODE.readSystemVersion);
    await t.discardInput();
    const panel = new WeActPanel(t, o.size, o.where, o.order, version);
    // Set before drawing: after a power cycle the 3.5″ may run a demo that keeps turning the picture.
    await t.write(W.setOrientation(0));
    await sleep(50);
    await panel.brightness(o.brightness);
    return panel;
  }

  async brightness(percent: number): Promise<void> {
    await this.t.write(W.brightnessPercent(percent, 300));
  }

  protected header(r: Rect): Buffer {
    return W.bitmapHeader(r);
  }

  protected async drawRect(header: Buffer, pixels: Buffer): Promise<void> {
    await this.t.write(header);
    await this.pixels(pixels);
    if (this.tuning.pauseMs) await sleep(this.tuning.pauseMs);
  }
}
