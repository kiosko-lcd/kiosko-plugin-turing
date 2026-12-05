/**
 * A Turing USB panel (protocol/turzx.ts) over a bulk link: say hello, stop
 * whatever it plays from its own storage, set the backlight, show whole
 * pictures.
 *
 * Every command is answered with 512 bytes; after the answer whatever else
 * the panel sends is read away with a short timeout before the next
 * command. Skipping that makes the panel stall after a few frames; a long
 * wait caps the frame rate (100 ms: under 9 frames a second), 5 ms worked
 * on one 8.8″. The wait is an option (`drainMs`) until real panels say more.
 */
import type { DeviceFrame, Localized } from '@kiosko/sdk';
import { CMD, MAX_IMAGE_BYTES, REPLY_SIZE, brightnessPacket, imageWrite, msSinceMidnight, parseFirmware, parseReply, playbackStatusPacket, stillPlaying, stopPlaybackPacket, syncPacket } from '../protocol/turzx.ts';
import type { TurzxModel } from '../models.ts';
import { PanelError, sleep, type Transport } from '../transport/transport.ts';
import type { Panel } from './panel.ts';

/** How long the panel may take to answer a command. */
export const REPLY_TIMEOUT_MS = 2000;
/** How long one write may take: a whole picture at USB high speed is a few tens of ms. */
export const WRITE_TIMEOUT_MS = 5000;

export interface TurzxPanelOptions {
  model: TurzxModel;
  /** `1cbe:0088 on 3-4`. */
  where: string;
  /** Read away what follows an answer for this long (ms). */
  drainMs: number;
  /** Stop a slideshow or video the panel plays from its own storage when connecting. */
  stopPlayback: boolean;
  /** Turns a PNG too big for the panel into a JPEG that fits. */
  toJpeg?: (png: Buffer, maxBytes: number) => Promise<Buffer>;
  /** The clock the headers carry (ms since local midnight). */
  now?: () => Date;
}

export class TurzxPanel implements Panel {
  readonly width: number;
  readonly height: number;
  description: string;
  firmware: string | null = null;
  private readonly t: Transport;
  private readonly o: TurzxPanelOptions;
  /** The last picture shown, for `refresh`. */
  private last: { kind: 'png' | 'jpeg'; data: Buffer } | null = null;

  constructor(t: Transport, o: TurzxPanelOptions) {
    this.t = t;
    this.o = o;
    this.width = o.model.width;
    this.height = o.model.height;
    this.description = `${o.model.name} (${o.where})`;
  }

  private ms(): number {
    return msSinceMidnight(this.o.now?.() ?? new Date());
  }

  /** Says hello and gets the panel ready for pictures. */
  async start(): Promise<void> {
    await this.t.discardInput();
    const sync = await this.exchange(syncPacket(this.ms()), CMD.sync);
    this.firmware = parseFirmware(sync);
    if (this.firmware) this.description = `${this.o.model.name} (${this.o.where}, firmware ${this.firmware})`;
    if (this.o.stopPlayback) {
      await this.exchange(stopPlaybackPacket(this.ms()), CMD.stopPlayback);
      // Wait for it to stop, a couple of seconds at most: a firmware that doesn't say is not waited for.
      for (let i = 0; i < 10; i++) {
        if (!stillPlaying(await this.exchange(playbackStatusPacket(this.ms()), CMD.playbackStatus))) break;
        await sleep(200);
      }
    }
  }

  /** Writes a command (and its data), reads its answer, reads away the rest. The answer must echo the command. */
  private async exchange(write: Buffer, cmd: number): Promise<Buffer> {
    await this.t.write(write, WRITE_TIMEOUT_MS);
    const reply = await this.t.read(REPLY_SIZE, REPLY_TIMEOUT_MS);
    if (!reply.length) throw new PanelError(`no answer to command ${cmd} within ${REPLY_TIMEOUT_MS} ms`, 'timeout');
    await this.drain();
    if (!parseReply(reply, cmd).echoes) throw new PanelError(`the answer to command ${cmd} was for command ${reply[0]}`, 'protocol');
    return reply;
  }

  private async drain(): Promise<void> {
    for (let i = 0; i < 8; i++) if ((await this.t.read(REPLY_SIZE, this.o.drainMs)).length === 0) return;
  }

  async brightness(percent: number): Promise<void> {
    await this.exchange(brightnessPacket(percent, this.ms()), CMD.brightness);
  }

  async show(frame: DeviceFrame): Promise<Localized | null> {
    if (frame.format !== 'png' && frame.format !== 'jpeg') throw new PanelError(`Turing USB panels take PNG or JPEG, not ${frame.format}`, 'refused');
    // The panel takes pictures of its own size only: a smaller one is drawn from the top and leaves the rest as it
    // was, a bigger one nobody has described. Neither is sent.
    if (frame.width !== this.width || frame.height !== this.height) {
      throw new PanelError(`a ${frame.width}×${frame.height} frame for a ${this.width}×${this.height} panel`, 'size', {
        hint: {
          en: `this panel is ${this.width}×${this.height}: make the screen ${this.width}×${this.height}, or ${this.height}×${this.width} turned 90° or 270°`,
          es: `esta pantalla es de ${this.width}×${this.height}: pon la pantalla a ${this.width}×${this.height}, o a ${this.height}×${this.width} girada 90° o 270°`,
        },
      });
    }
    let kind: 'png' | 'jpeg' = frame.format;
    let data = frame.data;
    let note: Localized | null = null;
    if (data.length > MAX_IMAGE_BYTES) {
      if (kind !== 'png' || !this.o.toJpeg) throw new PanelError(`a ${kb(data.length)} ${kind.toUpperCase()} is over the panel's ${kb(MAX_IMAGE_BYTES)}`, 'refused');
      data = await this.o.toJpeg(data, MAX_IMAGE_BYTES);
      kind = 'jpeg';
      note = { en: `a ${kb(frame.data.length)} PNG is over the panel's ${kb(MAX_IMAGE_BYTES)}: sent as JPEG`, es: `un PNG de ${kb(frame.data.length)} supera los ${kb(MAX_IMAGE_BYTES)} de la pantalla: enviado como JPEG` };
    }
    await this.picture(kind, data);
    return note;
  }

  private async picture(kind: 'png' | 'jpeg', data: Buffer): Promise<void> {
    const cmd = kind === 'png' ? CMD.png : CMD.jpeg;
    const reply = await this.exchange(imageWrite(kind, data, this.ms()), cmd);
    const r = parseReply(reply, cmd);
    if (!r.ok) throw new PanelError(`the panel answered ${r.status} to a ${kb(data.length)} ${kind.toUpperCase()}`, 'refused');
    this.last = { kind, data };
  }

  async refresh(): Promise<void> {
    if (this.last) await this.picture(this.last.kind, this.last.data);
  }

  close(): Promise<void> {
    return this.t.close();
  }
}

const kb = (n: number): string => `${Math.round(n / 1000)} KB`;

/** A PNG too big for the panel as a JPEG that fits, with the canvas Kiosko lends its plugins. */
export async function pngToJpeg(png: Buffer, maxBytes: number): Promise<Buffer> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  for (let q = 90; q >= 20; q -= 10) {
    const jpeg = await c.encode('jpeg', q);
    if (jpeg.length <= maxBytes) return jpeg;
  }
  throw new PanelError(`the picture doesn't fit in ${kb(maxBytes)} even as a JPEG at quality 20`, 'refused');
}
