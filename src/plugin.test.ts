import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { capabilitiesOf, defaultsOf, definePlugin, defineWidget, type DeviceFrame, type PluginDefinition } from '@kiosko/sdk';
import { Registry, Runtime, lintPlugin, normalize, openPluginDevice, type ScreenRunner } from '@kiosko/core';
import plugin from './index.ts';
import { makeDevices, parseLed, revADevice, turzxDevice, type DeviceDeps } from './devices.ts';
import { FakeSerial, FakeTurzx, FakeUsb, RevAFirmware, expected565, settle } from './test-helpers.ts';
import { VERSION } from './version.ts';

process.env.KIOSKO_QUIET = '1';
const json = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const en = (l: unknown) => (typeof l === 'string' ? l : ((l as { en?: string } | null)?.en ?? ''));

test('one version everywhere: package.json, the manifest and the plugin', () => {
  const pkg = json('package.json');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(plugin.version, pkg.version);
  assert.equal(VERSION, pkg.version);
  assert.equal(json('kiosko-manifest.json').version, pkg.version);
  assert.equal(pkg.kiosko.id, plugin.id);
  assert.equal(pkg.kiosko.sdk, plugin.sdk);
  assert.deepEqual(pkg.kiosko.languages, plugin.languages);
  assert.deepEqual(pkg.kiosko.requires, plugin.requires);
  assert.deepEqual(Object.keys(pkg.optionalDependencies).sort(), ['serialport', 'usb'], 'the native modules: optional, loaded only by the screens that need them');
});

test('it brings four screens and says what they touch: USB and serial devices, through native addons', () => {
  assert.deepEqual(plugin.permissions, { screens: ['turzx', 'rev-a', 'rev-b', 'weact'], devices: ['usb', 'serial', 'native'] });
  assert.deepEqual((plugin.devices ?? []).map((d) => d.id), ['turzx', 'rev-a', 'rev-b', 'weact']);
  assert.deepEqual(plugin.requires, ['devices']);
  assert.deepEqual(plugin.languages, ['en', 'es', 'de', 'zh-Hant', 'zh-Hans']);
});

test('Kiosko’s linter finds nothing wrong', () => {
  const issues = lintPlugin(plugin);
  assert.deepEqual(issues.filter((i) => i.level === 'error'), []);
  assert.deepEqual(issues, [], 'no warnings either');
});

test('what each screen can show: whole pictures for the USB panels, raw pixels and what changed for the serial ones', () => {
  const caps = Object.fromEntries((plugin.devices ?? []).map((d) => [d.id, capabilitiesOf(d, defaultsOf(d.options!) as never)]));
  assert.deepEqual(caps.turzx, { formats: ['png', 'jpeg'], maxBytes: 1_000_000, maxFps: 10, presence: true });
  const turzx = plugin.devices!.find((d) => d.id === 'turzx')!;
  assert.deepEqual(capabilitiesOf(turzx, { ...(defaultsOf(turzx.options!) as Record<string, unknown>), format: 'jpeg' } as never).formats, ['jpeg', 'png']);
  for (const id of ['rev-a', 'rev-b', 'weact']) {
    assert.deepEqual(caps[id]!.formats, ['rgba']);
    assert.equal(caps[id]!.partial, true);
    assert.equal(caps[id]!.presence, true);
    assert.equal(caps[id]!.rotates, undefined, 'Kiosko turns the frames');
  }
});

test('every option says what it is in every language; the ports are paths the person gives', () => {
  for (const d of plugin.devices ?? []) {
    const props = (d.options as { props: Record<string, { label?: unknown; help?: unknown; risk?: unknown }> }).props;
    for (const [k, f] of Object.entries(props)) {
      for (const lang of plugin.languages!) {
        assert.ok(typeof f.label === 'object' && (f.label as Record<string, string>)[lang], `${d.id}.${k} label in ${lang}`);
        assert.ok(typeof f.help === 'object' && (f.help as Record<string, string>)[lang], `${d.id}.${k} help in ${lang}`);
      }
      if (k === 'port') assert.equal(f.risk, 'path');
    }
  }
});

test('backplate colours: #rrggbb, or left alone', () => {
  assert.deepEqual(parseLed('#ff8000'), [255, 128, 0]);
  assert.deepEqual(parseLed(' 00FF7f '), [0, 255, 127]);
  assert.equal(parseLed(''), null);
  assert.equal(parseLed('orange'), null);
});

/* ---------- through Kiosko ---------- */

const quick: DeviceDeps['keeper'] = { pollMs: 0, retryMs: 10 };

test('through Kiosko’s device host: a Turing USB screen finds its panel, says it is there and shows a PNG', async () => {
  const dev = new FakeTurzx({ pid: 0x0028 });
  const def = turzxDevice({ loadUsb: async () => new FakeUsb([dev]), keeper: quick, platform: 'linux' });
  const logs: string[] = [];
  const screen = { id: 's', name: 'Round', width: 480, height: 480, rotate: 0, device: { driver: 'turing/turzx', model: '2.8', brightness: 30 } as never };
  const device = openPluginDevice(screen, { def, permissions: plugin.permissions! }, (m) => logs.push(m));
  try {
    const c = createCanvas(480, 480);
    c.getContext('2d').fillStyle = '#204060';
    c.getContext('2d').fillRect(0, 0, 480, 480);
    const png = await c.encode('png');
    assert.equal(png[25], 6, 'Kiosko’s canvas writes RGBA PNGs, which the 9.2″ needs');
    await device.send(png);
    await settle();
    assert.deepEqual(dev.commands(), [10, 111, 112, 14, 102]);
    assert.equal(dev.got.at(-2)!.header[8], 30, 'the brightness of the options');
    assert.ok(dev.got.at(-1)!.data.equals(png));
    assert.equal(device.status.ok, true);
    assert.match(device.status.message, /connected: Turing 2.8″ round \(1cbe:0028 on 3-7, firmware turzx_0001_0015\)/);
    assert.deepEqual(device.status.detected, { width: 480, height: 480 });
    assert.equal(device.presence?.state, 'present');
  } finally {
    device.close();
  }
  await settle();
  assert.deepEqual(dev.events.slice(-2), ['release', 'close'], 'let go when the screen closes');
});

test('through Kiosko’s device host: no panel plugged in pauses the screen and says so', async () => {
  const def = turzxDevice({ loadUsb: async () => new FakeUsb([]), keeper: quick });
  const screen = { id: 's', name: 'Bar', width: 480, height: 1920, rotate: 0, device: { driver: 'turing/turzx' } as never };
  const device = openPluginDevice(screen, { def, permissions: plugin.permissions! }, () => undefined);
  try {
    await settle();
    assert.equal(device.presence?.state, 'absent');
    assert.equal(device.status.ok, false);
    assert.match(device.status.message, /no Turing USB panel plugged in; waiting for it/);
  } finally {
    device.close();
  }
});

test('through Kiosko’s runtime: a page painted, adapted to raw RGBA and drawn on a revision A panel pixel for pixel', async () => {
  const fw = new RevAFirmware();
  const serial = new FakeSerial([{ path: '/dev/ttyACM0', vendorId: '1a86', productId: '5722', serialNumber: 'USB35INCHIPSV2', firmware: fw }]);
  const turing: PluginDefinition = { ...plugin, devices: [revADevice({ loadSerialport: async () => serial, keeper: quick, platform: 'linux' })] };
  const painter = definePlugin({
    id: 'dev',
    name: 'Dev',
    version: '0.0.1',
    widgets: [
      defineWidget({
        id: 'mark',
        name: 'Mark',
        chrome: 'bare',
        render: (g, ctx) => {
          g.fillStyle = '#2050a0';
          g.fillRect(ctx.box.x, ctx.box.y, ctx.box.w, ctx.box.h);
          g.fillStyle = '#ffcc00';
          g.fillRect(ctx.box.x + 10, ctx.box.y + 10, 50, 30);
        },
      }),
    ],
  });
  const reg = new Registry();
  reg.add(turing);
  reg.add(painter);
  const cfg = normalize({
    screens: [
      {
        id: 'a',
        name: 'A',
        width: 320,
        height: 480,
        device: { driver: 'turing/rev-a' },
        pixelShift: { enabled: false, amplitude: 0, periodMs: 60_000 },
        pages: [{ id: 'p', tiles: [{ id: 't', x: 0, y: 0, w: 6, h: 3, widgets: [{ id: 'w', type: 'dev/mark', options: {} }] }] }],
      },
    ],
  } as never);
  const rt = new Runtime(reg, cfg);
  rt.apply(cfg);
  try {
    const run = (rt as unknown as { runners: Map<string, ScreenRunner> }).runners.get('a')!;
    await run.update(Date.now());
    for (let i = 0; i < 100 && !fw.draws().length; i++) await settle();
    const frame = (run.device as unknown as { latest(): DeviceFrame | null }).latest();
    assert.ok(frame);
    assert.deepEqual([frame.format, frame.width, frame.height], ['rgba', 320, 480]);
    assert.deepEqual(fw.log.slice(0, 4), ['handshake', 'on', 'brightness 127', 'orientation 0 320x480']);
    assert.deepEqual(fw.draws(), ['draw 0,0 320x480']);
    assert.deepEqual(fw.fb, expected565(frame.data, 320, 480, 'rgb565le'));
    assert.deepEqual(fw.errors, []);
    assert.equal(run.device.status.ok, true);
  } finally {
    rt.stop();
  }
});

test('the real devices load without the native modules: they are looked for only when a screen opens', () => {
  assert.equal(makeDevices().length, 4);
  assert.match(en(plugin.description), /Not tried on real panels yet/);
});
