import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REV_A, REV_B, WEACT, samePort, serialFinder, turzxFinder } from './finders.ts';
import type { Panel } from './panels/panel.ts';
import { FakeSerial, FakeTurzx, FakeUsb } from './test-helpers.ts';
import type { PanelError } from './transport/transport.ts';

const en = (l: unknown) => (typeof l === 'string' ? l : ((l as { en?: string } | null)?.en ?? ''));
const never = async (): Promise<Panel> => {
  throw new Error('not opened in these tests');
};

test('Turing USB: only 1cbe and the known products, never the companion; a model keeps only its own', async () => {
  const devices = [
    new FakeTurzx({ pid: 0x0088, bus: 3, address: 7 }),
    new FakeTurzx({ pid: 0xf000, bus: 3, address: 8 }),
    new FakeTurzx({ pid: 0x0999, bus: 3, address: 9 }),
    new FakeTurzx({ vid: 0x1a86, pid: 0x0088, bus: 1, address: 2 }),
    new FakeTurzx({ pid: 0x0028, bus: 1, address: 5 }),
  ];
  const usb = new FakeUsb(devices);
  const all = await turzxFinder({ model: 'auto', serial: '' }, never, { loadUsb: async () => usb }).find();
  assert.deepEqual(
    all.map((f) => [f.key, f.where]),
    [
      ['3-7/1cbe:0088', '1cbe:0088 on 3-7'],
      ['1-5/1cbe:0028', '1cbe:0028 on 1-5'],
    ],
  );
  const round = await turzxFinder({ model: '2.8', serial: '' }, never, { loadUsb: async () => usb }).find();
  assert.deepEqual(round.map((f) => f.key), ['1-5/1cbe:0028']);
  assert.ok(devices.every((d) => !d.events.length), 'nothing opened to look');
});

test('Turing USB: a serial number is read once per device, and picks one of several', async () => {
  const a = new FakeTurzx({ address: 7, serial: 'AAA' });
  const b = new FakeTurzx({ address: 8, serial: 'BBB' });
  const finder = turzxFinder({ model: 'auto', serial: 'BBB' }, never, { loadUsb: async () => new FakeUsb([a, b]) });
  assert.match(en(finder.lookingFor), /no Turing USB panel with serial number BBB/);
  assert.deepEqual((await finder.find()).map((f) => f.key), ['3-8/1cbe:0088']);
  await finder.find();
  assert.deepEqual([a.events, b.events], [['open', 'close'], ['open', 'close']], 'opened once each to read it');
});

test('Turing USB: no permission to read a serial number says so; no libusb says why', async () => {
  const a = new FakeTurzx({ serial: 'AAA' });
  a.openError = 'LIBUSB_ERROR_ACCESS';
  await assert.rejects(turzxFinder({ model: 'auto', serial: 'AAA' }, never, { loadUsb: async () => new FakeUsb([a]), platform: 'linux' }).find(), (e: PanelError) => e.trouble === 'access');
  const missing = turzxFinder({ model: 'auto', serial: '' }, never, {
    loadUsb: async () => {
      throw new Error('Cannot find module usb');
    },
  });
  await assert.rejects(missing.find(), /Cannot find module/);
});

const ports = () =>
  new FakeSerial([
    { path: '/dev/ttyACM0', vendorId: '1a86', productId: '5722', serialNumber: 'USB35INCHIPSV2', pnpId: 'usb-Turing_UsbMonitor_USB35INCHIPSV2-if00' },
    { path: '/dev/ttyACM1', vendorId: '1a86', productId: '5722', serialNumber: '2017-2-25' },
    { path: '/dev/ttyACM2', vendorId: '1A86', productId: 'FE0C', serialNumber: 'AB0123' },
    { path: '/dev/ttyUSB0', vendorId: '1a86', productId: '7523' },
    { path: '/dev/ttyACM3', vendorId: '2341', productId: '0043' },
  ]);

test('serial panels: only their exact USB id; revisions A and B kept apart by serial number', async () => {
  const mod = ports();
  const deps = { loadSerialport: async () => mod };
  assert.deepEqual((await serialFinder(REV_A, { port: '', serial: '' }, never, deps).find()).map((f) => f.where), ['/dev/ttyACM0']);
  assert.deepEqual((await serialFinder(REV_B, { port: '', serial: '' }, never, deps).find()).map((f) => f.where), ['/dev/ttyACM1']);
  assert.deepEqual((await serialFinder(WEACT, { port: '', serial: '' }, never, deps).find()).map((f) => f.where), ['/dev/ttyACM2']);
  // A serial number neither says: either kind takes it, as the person chose.
  mod.ports.push({ path: '/dev/ttyACM4', vendorId: '1a86', productId: '5722', serialNumber: '0000' });
  assert.deepEqual((await serialFinder(REV_A, { port: '', serial: '' }, never, deps).find()).map((f) => f.where), ['/dev/ttyACM0', '/dev/ttyACM4']);
  assert.deepEqual((await serialFinder(REV_B, { port: '', serial: '' }, never, deps).find()).map((f) => f.where), ['/dev/ttyACM1', '/dev/ttyACM4']);
});

test('serial panels: a port named by path, by its by-id name, or COM in any case; one of another kind is left alone and says why', async () => {
  const mod = ports();
  const deps = { loadSerialport: async () => mod };
  const byId = serialFinder(REV_A, { port: '/dev/serial/by-id/usb-Turing_UsbMonitor_USB35INCHIPSV2-if00', serial: '' }, never, deps);
  assert.deepEqual((await byId.find()).map((f) => f.where), ['/dev/ttyACM0']);
  const other = serialFinder(REV_A, { port: '/dev/ttyACM3', serial: '' }, never, deps);
  assert.deepEqual(await other.find(), []);
  assert.match(en(other.aside), /\/dev\/ttyACM3 is not a revision A panel .* \(its USB id is 2341:0043, not 1a86:5722\); nothing is sent to it/);
  const gone = serialFinder(WEACT, { port: '/dev/ttyACM9', serial: '' }, never, deps);
  assert.deepEqual(await gone.find(), []);
  assert.equal(gone.aside, null);
  assert.match(en(gone.lookingFor), /\/dev\/ttyACM9 is not there/);
  assert.equal(samePort({ path: 'COM3' }, 'com3'), true);
  assert.equal(samePort({ path: '/dev/ttyACM0' }, '/dev/ttyACM1'), false);
});

test('serial panels: the other revision’s panel, alone, says which screen to give it', async () => {
  const mod = new FakeSerial([{ path: '/dev/ttyACM1', vendorId: '1a86', productId: '5722', serialNumber: '2017-2-25' }]);
  const a = serialFinder(REV_A, { port: '', serial: '' }, never, { loadSerialport: async () => mod });
  assert.deepEqual(await a.find(), []);
  assert.match(en(a.aside), /has serial number 2017-2-25: it is a revision B/);
  const bySerial = serialFinder(REV_B, { port: '', serial: '2017-2-25' }, never, { loadSerialport: async () => mod });
  assert.equal((await bySerial.find()).length, 1);
});
