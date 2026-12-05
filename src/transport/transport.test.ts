import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakePort, FakeSerial, FakeTurzx, settle } from '../test-helpers.ts';
import { SerialLink, portIs } from './serial.ts';
import { PanelError, asPanelError, troubleOf } from './transport.ts';
import { UsbBulk, locationOf, serialOf } from './usb.ts';

const en = (l: PanelError['hint']) => (typeof l === 'string' ? l : (l?.en ?? ''));

test('USB: interface 0 claimed, the configuration set only when it isn’t 1, the kernel driver given back on close', async () => {
  const d = new FakeTurzx();
  d.kernelDriver = true;
  d.configDescriptor = { bConfigurationValue: 0 };
  const link = await UsbBulk.open(d, { iface: 0, platform: 'linux' });
  assert.deepEqual(d.events, ['open', 'configuration 1', 'detach', 'claim']);
  await link.close();
  await link.close();
  assert.deepEqual(d.events.slice(4), ['release', 'attach', 'close'], 'closed once');

  const e = new FakeTurzx();
  await (await UsbBulk.open(e, { iface: 0, platform: 'linux' })).close();
  assert.deepEqual(e.events, ['open', 'claim', 'release', 'close'], 'configuration 1 already: not set again; no driver to detach');
});

test('USB: a read with nothing to read is empty, not an error; a write to an unplugged panel is "gone"', async () => {
  const d = new FakeTurzx();
  const link = await UsbBulk.open(d, { iface: 0, platform: 'linux' });
  assert.equal((await link.read(512, 5)).length, 0);
  d.gone = true;
  await assert.rejects(link.write(Buffer.alloc(512)), (e: PanelError) => e.trouble === 'gone' && e.fatal);
  await assert.rejects(link.read(512, 5), (e: PanelError) => e.trouble === 'gone');
  await link.close();
  await assert.rejects(link.write(Buffer.alloc(1)), (e: PanelError) => e.trouble === 'gone');
});

test('USB: no permission says how to give it on Linux; Windows without WinUSB points at Zadig', async () => {
  const d = new FakeTurzx();
  d.openError = 'LIBUSB_ERROR_ACCESS';
  await assert.rejects(UsbBulk.open(d, { iface: 0, platform: 'linux' }), (e: PanelError) => e.trouble === 'access' && /udev rule/.test(en(e.hint)));
  d.openError = 'LIBUSB_ERROR_NOT_SUPPORTED';
  await assert.rejects(UsbBulk.open(d, { iface: 0, platform: 'win32' }), (e: PanelError) => e.trouble === 'driver' && /Zadig/.test(en(e.hint)));
  d.openError = 'LIBUSB_ERROR_BUSY';
  await assert.rejects(UsbBulk.open(d, { iface: 0, platform: 'linux' }), (e: PanelError) => e.trouble === 'busy' && /another program/.test(en(e.hint)));
});

test('USB: where a device is and its serial number', async () => {
  const d = new FakeTurzx({ bus: 1, address: 12, serial: ' ABC123 ' });
  assert.equal(locationOf(d), '1-12');
  assert.deepEqual(await serialOf(d), { serial: 'ABC123' });
  d.openError = 'LIBUSB_ERROR_ACCESS';
  assert.match((await serialOf(d)).error ?? '', /ACCESS/);
  d.deviceDescriptor.iSerialNumber = 0;
  assert.deepEqual(await serialOf(d), {});
});

test('kinds of trouble from the errors of libusb and of serial ports, on each system', () => {
  assert.equal(troubleOf(new Error('LIBUSB_ERROR_NO_DEVICE')), 'gone');
  assert.equal(troubleOf(new Error('LIBUSB_ERROR_TIMEOUT')), 'timeout');
  assert.equal(troubleOf(new Error('Error: Permission denied, cannot open /dev/ttyACM0'), 'linux'), 'access');
  assert.equal(troubleOf(new Error('Error: Resource temporarily unavailable Cannot lock port'), 'linux'), 'busy');
  assert.equal(troubleOf(new Error('Opening COM3: Access denied'), 'win32'), 'busy');
  assert.equal(troubleOf(new Error('Opening COM3: File not found'), 'win32'), 'gone');
  assert.equal(troubleOf(Object.assign(new Error('x'), { disconnected: true })), 'gone');
  const e = asPanelError(new Error('Error: Permission denied, cannot open /dev/ttyACM0'), 'serial', 'linux');
  assert.match(en(e.hint), /dialout/);
  assert.equal(asPanelError(e, 'usb'), e, 'a PanelError stays as it is');
  assert.equal(new PanelError('x', 'refused').fatal, false);
  assert.equal(new PanelError('x', 'size').fatal, false);
  assert.equal(new PanelError('x', 'timeout').fatal, true);
});

test('serial: 115200 8N1, no flow control; every write drained; reads gather what comes until enough or the timeout', async () => {
  const echo = { take: (d: Buffer) => Buffer.concat([d, d]) };
  const mod = new FakeSerial([{ path: '/dev/ttyACM0', vendorId: '1a86', productId: '5722', firmware: echo }]);
  const link = await SerialLink.open(mod, '/dev/ttyACM0', { platform: 'linux' });
  const port = mod.opened[0]!;
  assert.deepEqual([port.options.baudRate, port.options.dataBits, port.options.stopBits, port.options.parity, port.options.rtscts], [115200, 8, 1, 'none', false]);
  await link.write(Buffer.from('ab'));
  assert.deepEqual(port.writes.map(String), ['ab']);
  assert.equal(String(await link.read(3, 200)), 'aba', 'up to max');
  assert.equal(String(await link.read(10, 20)), 'b', 'what came, at the timeout');
  assert.equal((await link.read(10, 5)).length, 0);
  await link.write(Buffer.from('cd'));
  await settle();
  await link.discardInput();
  assert.equal(port.flushed, 1);
  assert.equal((await link.read(10, 5)).length, 0, 'dropped');
  await link.close();
  assert.equal(port.isOpen, false);
});

test('serial: a port unplugged under it is "gone"; one that can’t be opened says why', async () => {
  const mod = new FakeSerial([{ path: '/dev/ttyACM0', vendorId: '1a86', productId: '5722' }]);
  const link = await SerialLink.open(mod, '/dev/ttyACM0', { platform: 'linux' });
  (mod.opened[0] as FakePort).unplug();
  await assert.rejects(link.write(Buffer.from('x')), (e: PanelError) => e.trouble === 'gone' && e.fatal);
  mod.openError = 'Error: Permission denied, cannot open /dev/ttyACM0';
  await assert.rejects(SerialLink.open(mod, '/dev/ttyACM0', { platform: 'linux' }), (e: PanelError) => e.trouble === 'access' && /dialout/.test(en(e.hint)));
  mod.openError = null;
  await assert.rejects(SerialLink.open(mod, '/dev/ttyACM9', { platform: 'linux' }), (e: PanelError) => e.trouble === 'gone');
});

test('serial: a port is a device by its hex ids, in either case', () => {
  assert.equal(portIs({ path: 'x', vendorId: '1A86', productId: 'FE0C' }, 0x1a86, 0xfe0c), true);
  assert.equal(portIs({ path: 'x', vendorId: '1a86', productId: '7523' }, 0x1a86, 0x5722), false);
  assert.equal(portIs({ path: 'x' }, 0x1a86, 0x5722), false);
});
