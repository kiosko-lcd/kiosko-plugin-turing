/**
 * Keeps one screen's panel connected, the way Kiosko's own USB screens do
 * (packages/core's UsbDevice): it looks for the panel every few seconds
 * without opening anything (and says whether it is there, so Kiosko pauses
 * the screen while it isn't), opens it when it is, and after any error
 * closes it and tries again later and later (1 s, 2, 4… up to 30 s; at once
 * when it is plugged in again).
 *
 * Kiosko sends a frame only when the picture changes, so the latest one is
 * kept: a panel opened again (or plugged in again) gets it at once. Every
 * use of the panel goes through one queue: the panels take one command
 * stream at a time.
 */
import type { DeviceContext, DeviceFrame, DevicePresence, DeviceStatusReport, Localized } from '@kiosko/sdk';
import type { Finder, Found, Panel } from './panels/panel.ts';
import { PanelError, asPanelError, hintFor } from './transport/transport.ts';
import { join, says } from './i18n.ts';

export interface KeeperOptions {
  /** `usb` or `serial`: for the hints. */
  link: 'usb' | 'serial';
  /** The backlight the screen's options ask for, 0–100. */
  brightness: number;
  /** Look for the panel this often (ms); 0: only when asked (tests). */
  pollMs?: number;
  /** Show the last picture again after this long without sending one (ms); 0: never. */
  keepaliveMs?: number;
  /** The first wait after a failure (ms), doubled each time, up to 30 times it. */
  retryMs?: number;
  now?: () => number;
}

type Ctx = Pick<DeviceContext<unknown>, 'setPresence' | 'setStatus' | 'log' | 'signal'>;

export class Keeper {
  private readonly ctx: Ctx;
  private readonly finder: Finder;
  private readonly o: Required<Omit<KeeperOptions, 'now'>> & { now: () => number };
  private panel: Panel | null = null;
  private panelKey: string | null = null;
  private latest: DeviceFrame | null = null;
  /** The latest frame still has to reach the panel. */
  private pending = false;
  private shownSeq = 0;
  private lastOut = 0;
  private failures = 0;
  private retryAt = 0;
  private dim: number | null = null;
  private presence: DevicePresence | null = null;
  private lastError: PanelError | null = null;
  /** Notes for the card while connected: from opening it (a model the panel disagrees with, several panels), from the last frame (a size mismatch, a PNG sent as JPEG). */
  private openNote: Localized | null = null;
  private showNote: Localized | null = null;
  private lastSaid = '';
  private said: DeviceStatusReport | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(ctx: Ctx, finder: Finder, o: KeeperOptions) {
    this.ctx = ctx;
    this.finder = finder;
    this.o = { pollMs: 3000, keepaliveMs: 0, retryMs: 1000, ...o, now: o.now ?? Date.now };
    ctx.signal.addEventListener('abort', () => void this.close(), { once: true });
  }

  /** Looks at once, then every `pollMs`. */
  start(): this {
    void this.tick();
    if (this.o.pollMs > 0) {
      this.timer = setInterval(() => void this.tick(), this.o.pollMs);
      this.timer.unref?.();
    }
    return this;
  }

  /** One thing at a time on the panel. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private status(ok: boolean, message: Localized, detected?: { width: number; height: number }): void {
    const key = JSON.stringify([ok, message]);
    this.said = { ok, message, ...(detected ? { detected } : {}) };
    this.ctx.setStatus(this.said);
    if (key !== this.lastSaid) {
      this.lastSaid = key;
      this.ctx.log(typeof message === 'string' ? message : message.en);
    }
  }

  private present(state: DevicePresence, why: string): void {
    if (state === this.presence) return;
    this.presence = state;
    this.ctx.setPresence(state, why);
  }

  /** The panels plugged in, saying so (presence and the card); null when it can't look. */
  private async look(): Promise<Found[] | null> {
    let found: Found[];
    try {
      found = await this.finder.find();
    } catch (err) {
      const e = asPanelError(err, this.o.link);
      // Can't tell: Kiosko paints as always, and the card says why.
      this.present('unknown', e.message);
      this.status(false, join(e.message, e.hint ?? hintFor(e.trouble, this.o.link)));
      return null;
    }
    if (!found.length) {
      if (this.presence !== 'absent') {
        // Plugged in again later: no backoff left over from before.
        this.failures = 0;
        this.retryAt = 0;
      }
      this.present('absent', typeof this.finder.lookingFor === 'string' ? this.finder.lookingFor : this.finder.lookingFor.en);
      this.status(false, this.finder.aside ?? this.finder.lookingFor);
      return [];
    }
    this.present('present', found[0]!.where);
    return found;
  }

  /** What `start` runs every `pollMs`: notices a panel unplugged or plugged in, reconnects, keeps it alive. */
  tick(): Promise<void> {
    return this.run(async () => {
      if (this.closed) return;
      const found = await this.look();
      if (this.closed || !found) return;
      if (this.panel) {
        if (!found.some((f) => f.key === this.panelKey)) {
          await this.drop();
          if (!found.length) return;
        } else {
          const idle = this.o.keepaliveMs > 0 && this.lastOut > 0 && this.o.now() - this.lastOut >= this.o.keepaliveMs;
          if (idle && this.panel.refresh) {
            try {
              await this.panel.refresh();
              this.lastOut = this.o.now();
            } catch (err) {
              await this.fail(err);
            }
          }
          return;
        }
      }
      await this.pump(found);
    });
  }

  /** A new frame: shown as soon as the panel takes it; rejects when it couldn't be (the card says why). */
  send(frame: DeviceFrame): Promise<void> {
    this.latest = frame;
    this.pending = true;
    return this.run(async () => {
      if (this.closed) return;
      if (this.pending) await this.pump(null);
      // Shown, or a newer one was.
      if (this.shownSeq >= frame.seq) return;
      // Kept for when the panel is back. Said again, so the card keeps these words and not the bare error.
      if (this.said) this.ctx.setStatus(this.said);
      throw this.lastError ?? new PanelError('the panel is not connected', 'gone');
    });
  }

  /**
   * Connects if it isn't (and may: not before `retryAt`), then shows the
   * latest frame if it is pending. `found`: what was just looked up.
   */
  private async pump(found: Found[] | null): Promise<void> {
    if (!this.panel) {
      if (this.o.now() < this.retryAt) return;
      const list = found ?? (await this.look());
      if (!list?.length || this.closed) return;
      await this.connect(list);
      if (!this.panel) return;
    }
    if (!this.pending || !this.latest) return;
    const frame = this.latest;
    this.pending = false;
    try {
      const note = await this.panel.show(frame);
      this.shownSeq = frame.seq;
      this.lastOut = this.o.now();
      const changed = JSON.stringify(note) !== JSON.stringify(this.showNote);
      this.showNote = note;
      if (this.lastError || changed) {
        this.lastError = null;
        this.connected();
      }
    } catch (err) {
      await this.fail(err);
    }
  }

  private async connect(list: Found[]): Promise<void> {
    const f = list[0]!;
    let panel: Panel;
    try {
      panel = await f.open();
    } catch (err) {
      await this.fail(err);
      return;
    }
    if (this.closed) {
      await panel.close().catch(() => undefined);
      return;
    }
    this.panel = panel;
    this.panelKey = f.key;
    this.failures = 0;
    this.lastError = null;
    this.openNote = panel.note || list.length > 1 ? join(panel.note, list.length > 1 ? says.several(list.length) : null) : null;
    this.showNote = null;
    try {
      await panel.brightness(this.dim ?? this.o.brightness);
    } catch (err) {
      await this.fail(err);
      return;
    }
    this.connected();
    // A panel just opened shows something else: the latest frame goes again.
    if (this.latest) this.pending = true;
  }

  private connected(): void {
    if (!this.panel) return;
    this.status(true, join(says.connected(this.panel.description), this.openNote, this.showNote), { width: this.panel.width, height: this.panel.height });
  }

  /** After an error: a frame refused or of the wrong size leaves the link open; anything else closes it and tries again later. */
  private async fail(err: unknown): Promise<void> {
    const e = asPanelError(err, this.o.link);
    this.lastError = e;
    const hint = e.hint ?? hintFor(e.trouble, this.o.link);
    if (!e.fatal && this.panel) {
      this.status(false, join(e.message, hint), { width: this.panel.width, height: this.panel.height });
      return;
    }
    await this.drop();
    this.failures++;
    const wait = Math.min(30 * this.o.retryMs, this.o.retryMs * 2 ** Math.min(this.failures - 1, 5));
    this.retryAt = this.o.now() + wait;
    if (this.latest) this.pending = true;
    this.status(false, join(e.message, hint ?? null, says.retrying(Math.ceil(wait / 1000))));
  }

  private async drop(): Promise<void> {
    const p = this.panel;
    this.panel = null;
    this.panelKey = null;
    if (p) await p.close().catch(() => undefined);
  }

  /** The backlight: 0–100, or null for the screen's own setting. */
  setDim(level: number | null): Promise<void> {
    // Kiosko says it every few seconds, mostly the same.
    if (level === this.dim) return Promise.resolve();
    this.dim = level;
    return this.run(async () => {
      if (!this.panel || this.closed) return;
      try {
        await this.panel.brightness(level ?? this.o.brightness);
      } catch (err) {
        await this.fail(err);
      }
    });
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Not through the queue's turn: a send stuck on a dead link must not keep the panel from being let go.
    const p = this.panel;
    this.panel = null;
    return p ? p.close().catch(() => undefined) : Promise.resolve();
  }
}
