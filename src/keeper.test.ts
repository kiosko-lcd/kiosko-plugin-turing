import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceFrame, Localized } from '@kiosko/sdk';
import { Keeper } from './keeper.ts';
import type { Finder, Found, Panel } from './panels/panel.ts';
import { fakeContext, rgbaFrame } from './test-helpers.ts';
import { PanelError } from './transport/transport.ts';

/** A panel in memory: what it showed, its backlight, and an error to throw next. */
class MemPanel implements Panel {
  readonly width = 4;
  readonly height = 2;
  readonly description = 'test panel (here)';
  note: Localized | null = null;
  shown: number[] = [];
  backlight: number[] = [];
  refreshed = 0;
  closed = false;
  fail: Error | null = null;
  hang = false;
  async show(f: DeviceFrame): Promise<Localized | null> {
    if (this.hang) await new Promise(() => undefined);
    if (this.fail) {
      const e = this.fail;
      this.fail = null;
      throw e;
    }
    this.shown.push(f.seq);
    return null;
  }
  async brightness(p: number): Promise<void> {
    this.backlight.push(p);
  }
  async refresh(): Promise<void> {
    this.refreshed++;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

/** A plug with one panel behind it: in or out, and how opening it goes. */
class Plug implements Finder {
  readonly lookingFor: Localized = { en: 'no test panel plugged in; waiting for it', es: 'no hay ninguna pantalla de prueba enchufada; esperándola' };
  in = false;
  count = 1;
  opened: MemPanel[] = [];
  openError: Error | null = null;
  lookError: Error | null = null;
  get panel(): MemPanel {
    return this.opened.at(-1)!;
  }
  async find(): Promise<Found[]> {
    if (this.lookError) throw this.lookError;
    if (!this.in) return [];
    return Array.from({ length: this.count }, (_, i) => ({
      key: `k${i}`,
      where: `here ${i}`,
      open: async () => {
        if (this.openError) throw this.openError;
        const p = new MemPanel();
        this.opened.push(p);
        return p;
      },
    }));
  }
}

const frame = (seq: number) => rgbaFrame(4, 2, seq, () => [seq, seq, seq]);

function setup(o: { keepaliveMs?: number } = {}) {
  const clock = { t: 1_000_000 };
  const plug = new Plug();
  const c = fakeContext({});
  const keeper = new Keeper(c.ctx, plug, { link: 'usb', brightness: 40, pollMs: 0, retryMs: 1000, keepaliveMs: o.keepaliveMs ?? 0, now: () => clock.t });
  return { clock, plug, keeper, ...c };
}

test('absent while unplugged; opened when plugged in, backlight set, the latest frame shown at once', async () => {
  const { plug, keeper, presence, said, last } = setup();
  await keeper.tick();
  assert.deepEqual(presence, ['absent']);
  assert.match(said(), /no test panel plugged in/);
  await assert.rejects(keeper.send(frame(1)));
  assert.match(said(), /no test panel plugged in/, 'the card keeps saying why, not the bare error');
  plug.in = true;
  await keeper.tick();
  assert.deepEqual(presence, ['absent', 'present']);
  assert.deepEqual(plug.panel.backlight, [40]);
  assert.deepEqual(plug.panel.shown, [1], 'the frame kept while it was away');
  assert.equal(last()?.ok, true);
  assert.deepEqual(last()?.detected, { width: 4, height: 2 });
  assert.match(said(), /connected: test panel \(here\)/);
  await keeper.send(frame(2));
  assert.deepEqual(plug.panel.shown, [1, 2]);
});

test('an error closes the panel and tries again later, waiting twice as long each time; the latest frame goes again', async () => {
  const { clock, plug, keeper, said } = setup();
  plug.in = true;
  await keeper.tick();
  await keeper.send(frame(1));
  const first = plug.panel;
  first.fail = new PanelError('no answer to command 102 within 2000 ms', 'timeout');
  await assert.rejects(keeper.send(frame(2)), /no answer/);
  assert.equal(first.closed, true);
  assert.match(said(), /no answer to command 102.*stopped answering.*trying again in 1 s/);
  clock.t += 500;
  await keeper.tick();
  assert.equal(plug.opened.length, 1, 'not before its time');
  plug.openError = new PanelError('busy', 'busy');
  clock.t += 600;
  await keeper.tick();
  assert.match(said(), /trying again in 2 s/);
  clock.t += 2000;
  await keeper.tick();
  assert.match(said(), /trying again in 4 s/);
  plug.openError = null;
  clock.t += 4000;
  await keeper.tick();
  assert.equal(plug.opened.length, 2);
  assert.deepEqual(plug.panel.shown, [2], 'the frame it couldn’t show');
  assert.match(said(), /connected/);
});

test('a frame refused or of the wrong size keeps the link, and the card says so until one goes', async () => {
  const { plug, keeper, last, said } = setup();
  plug.in = true;
  await keeper.tick();
  plug.panel.fail = new PanelError('a 8×2 frame for a 4×2 panel', 'size', { hint: { en: 'make the screen 4×2', es: 'pon la pantalla a 4×2' } });
  await assert.rejects(keeper.send(frame(1)));
  assert.equal(plug.panel.closed, false);
  assert.equal(last()?.ok, false);
  assert.match(said(), /8×2 frame.*make the screen 4×2/);
  await keeper.send(frame(2));
  assert.equal(last()?.ok, true);
  assert.equal(plug.opened.length, 1);
});

test('unplugged: closed and absent; plugged in again: opened at once, with no wait left over', async () => {
  const { clock, plug, keeper, presence } = setup();
  plug.in = true;
  await keeper.tick();
  plug.panel.fail = new PanelError('gone', 'gone');
  await assert.rejects(keeper.send(frame(1)));
  plug.in = false;
  await keeper.tick();
  assert.deepEqual(presence, ['present', 'absent']);
  plug.in = true;
  await keeper.tick();
  assert.equal(plug.opened.length, 2, 'not waiting out the second it had');
  assert.deepEqual(plug.panel.shown, [1]);
  clock.t += 1;
});

test('a panel unplugged without an error is noticed by looking, and closed', async () => {
  const { plug, keeper } = setup();
  plug.in = true;
  await keeper.tick();
  const p = plug.panel;
  plug.in = false;
  await keeper.tick();
  assert.equal(p.closed, true);
});

test('several plugged in: the first, and the card says how to choose', async () => {
  const { plug, keeper, said } = setup();
  plug.in = true;
  plug.count = 2;
  await keeper.tick();
  assert.match(said(), /2 panels of this kind are plugged in: using the first/);
});

test('keep-alive: the last picture again after a quiet while, only when asked for', async () => {
  const { clock, plug, keeper } = setup({ keepaliveMs: 20_000 });
  plug.in = true;
  await keeper.tick();
  await keeper.send(frame(1));
  clock.t += 19_000;
  await keeper.tick();
  assert.equal(plug.panel.refreshed, 0);
  clock.t += 1_000;
  await keeper.tick();
  assert.equal(plug.panel.refreshed, 1);
  await keeper.tick();
  assert.equal(plug.panel.refreshed, 1, 'then another quiet while');
});

test('the backlight from Kiosko: sent once per change, back to the screen’s own with null', async () => {
  const { plug, keeper } = setup();
  plug.in = true;
  await keeper.tick();
  await keeper.setDim(null);
  await keeper.setDim(0);
  await keeper.setDim(0);
  await keeper.setDim(null);
  assert.deepEqual(plug.panel.backlight, [40, 0, 40]);
});

test('no way to look (no native module): presence unknown, and the card says why', async () => {
  const { plug, keeper, presence, said } = setup();
  plug.lookError = new PanelError('cannot load the "usb" package (libusb): not found', 'module');
  await keeper.tick();
  assert.deepEqual(presence, ['unknown']);
  assert.match(said(), /cannot load the "usb" package.*reinstall the plugin/);
});

test('closing lets go of the panel even while a frame is stuck; aborting the screen closes it too', async () => {
  const { plug, keeper, abort } = setup();
  plug.in = true;
  await keeper.tick();
  plug.panel.hang = true;
  void keeper.send(frame(1)).catch(() => undefined);
  await new Promise((r) => setImmediate(r));
  await keeper.close();
  assert.equal(plug.panel.closed, true);

  const other = setup();
  other.plug.in = true;
  await other.keeper.tick();
  other.abort.abort();
  await new Promise((r) => setImmediate(r));
  assert.equal(other.plug.panel.closed, true);
  abort.abort();
});
