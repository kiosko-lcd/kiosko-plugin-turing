/**
 * Fakes for the tests: the parts of the `usb` and `serialport` modules the
 * plugin uses, and a stand-in for each panel's firmware that takes what is
 * written as the protocol description says the panel would (counting the
 * pixels a rectangle promised, refusing a command that shares a transfer
 * with pixels) and keeps the picture it would show. No native module, no
 * hardware.
 */
import type { DeviceFrame, DevicePresence, DeviceStatusReport } from '@kiosko/sdk';
import { brg565, rgb565, type PixelOrder } from './pixels.ts';
import { unseal } from './protocol/turzx.ts';
import type { PortInfo, SerialModuleLike, SerialPortLike, SerialPortOpenOptions } from './transport/serial.ts';
import type { UsbDeviceLike, UsbEndpointLike, UsbInterfaceLike, UsbModuleLike } from './transport/usb.ts';

const later = (fn: () => void): void => void setImmediate(fn);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/* ---------- libusb and a Turing USB panel ---------- */

export interface TurzxCommand {
  cmd: number;
  /** The decrypted 500-byte header. */
  header: Buffer;
  /** What followed the 512-byte packet in the same write. */
  data: Buffer;
}

/** A Turing USB panel on a fake libusb: decrypts every command, answers it as the description says. */
export class FakeTurzx implements UsbDeviceLike {
  deviceDescriptor: { idVendor: number; idProduct: number; iSerialNumber: number };
  busNumber: number;
  deviceAddress: number;
  configDescriptor: { bConfigurationValue: number } | null = { bConfigurationValue: 1 };
  serial: string;
  firmware = 'turzx_0001_0015';
  /** Status polls (112) that still say it is playing. */
  playing = 0;
  /** Byte 1 of the answer to a picture. */
  pictureStatus = 200;
  /** Blocks of 512 bytes it sends after each answer (read away by the panel code). */
  extra = 0;
  /** Answers nothing. */
  silent = false;
  /** Answers with this command number instead. */
  echo: number | null = null;
  /** Unplugged: everything fails. */
  gone = false;
  /** libusb's error when opening (`LIBUSB_ERROR_ACCESS`). */
  openError: string | null = null;
  kernelDriver = false;
  got: TurzxCommand[] = [];
  events: string[] = [];
  /** Writes whose 512-byte packet didn't end in 6 zeros and A1 1A. */
  bad: string[] = [];
  private inbox: Buffer[] = [];
  private readonly iface: UsbInterfaceLike;

  constructor(o: { pid?: number; bus?: number; address?: number; serial?: string; vid?: number } = {}) {
    this.deviceDescriptor = { idVendor: o.vid ?? 0x1cbe, idProduct: o.pid ?? 0x0088, iSerialNumber: 3 };
    this.busNumber = o.bus ?? 3;
    this.deviceAddress = o.address ?? 7;
    this.serial = o.serial ?? 'CT0001';
    const out: UsbEndpointLike = { direction: 'out', transferType: 2, address: 0x01, timeout: 0, transfer: (data, cb) => this.take(data as Buffer, cb) };
    const inp: UsbEndpointLike = { direction: 'in', transferType: 2, address: 0x81, timeout: 0, transfer: (_len, cb) => this.give(cb) };
    this.iface = {
      endpoints: [out, inp],
      isKernelDriverActive: () => this.kernelDriver,
      detachKernelDriver: () => {
        this.kernelDriver = false;
        this.events.push('detach');
      },
      attachKernelDriver: () => void this.events.push('attach'),
      claim: () => void this.events.push('claim'),
      release: (_close, cb) => {
        this.events.push('release');
        cb();
      },
    };
  }

  open(): void {
    if (this.gone) throw new Error('LIBUSB_ERROR_NO_DEVICE');
    if (this.openError) throw new Error(this.openError);
    this.events.push('open');
  }
  close(): void {
    this.events.push('close');
  }
  setConfiguration(value: number, cb: (err?: Error | null) => void): void {
    this.events.push(`configuration ${value}`);
    cb();
  }
  interface(): UsbInterfaceLike {
    return this.iface;
  }
  getStringDescriptor(_index: number, cb: (err?: Error | null, value?: string) => void): void {
    cb(null, this.serial);
  }

  /** The commands it got, by number. */
  commands(): number[] {
    return this.got.map((c) => c.cmd);
  }

  private take(data: Buffer, cb: (err?: Error | null, n?: Buffer | number) => void): void {
    if (this.gone) return later(() => cb(new Error('LIBUSB_ERROR_NO_DEVICE')));
    const packet = data.subarray(0, 512);
    if (packet.length !== 512 || packet[510] !== 0xa1 || packet[511] !== 0x1a || packet.subarray(504, 510).some((b) => b !== 0)) this.bad.push(hex(packet.subarray(500)));
    const header = unseal(packet);
    const cmd = header[0]!;
    this.got.push({ cmd, header, data: Buffer.from(data.subarray(512)) });
    if (!this.silent) {
      const reply = Buffer.alloc(512);
      reply[0] = this.echo ?? cmd;
      reply[1] = cmd === 101 || cmd === 102 ? this.pictureStatus : 200;
      if (cmd === 10) reply.write(this.firmware, 8, 'ascii');
      if (cmd === 112) reply[8] = this.playing > 0 ? (this.playing--, 1) : 0;
      this.inbox.push(reply);
      for (let i = 0; i < this.extra; i++) this.inbox.push(Buffer.alloc(512, 0xee));
    }
    later(() => cb(null, data.length));
  }

  private give(cb: (err?: Error | null, data?: Buffer | number) => void): void {
    if (this.gone) return later(() => cb(new Error('LIBUSB_ERROR_NO_DEVICE')));
    const next = this.inbox.shift();
    if (next) return later(() => cb(null, next));
    later(() => cb(Object.assign(new Error('LIBUSB_TRANSFER_TIMED_OUT'), { errno: 2 })));
  }
}

export class FakeUsb implements UsbModuleLike {
  devices: UsbDeviceLike[];
  constructor(devices: UsbDeviceLike[] = []) {
    this.devices = devices;
  }
  getDeviceList(): UsbDeviceLike[] {
    return this.devices;
  }
}

/* ---------- serialport and the serial panels ---------- */

/** What a serial panel does with each write; what it answers, if anything. */
export interface Firmware {
  take(data: Buffer): Buffer | null;
}

export type FakePortInfo = PortInfo & { firmware?: Firmware };

export class FakeSerial implements SerialModuleLike {
  ports: FakePortInfo[];
  opened: FakePort[] = [];
  /** The error opening a port gives (`EACCES: permission denied`). */
  openError: string | null = null;
  readonly SerialPort: SerialModuleLike['SerialPort'];

  constructor(ports: FakePortInfo[] = []) {
    this.ports = ports;
    const mod = this;
    this.SerialPort = class extends FakePort {
      constructor(o: SerialPortOpenOptions) {
        super(mod, o);
        mod.opened.push(this);
      }
      static async list(): Promise<PortInfo[]> {
        return mod.ports.map(({ firmware: _f, ...p }) => p);
      }
    };
  }
}

export class FakePort implements SerialPortLike {
  readonly options: SerialPortOpenOptions;
  writes: Buffer[] = [];
  isOpen = false;
  flushed = 0;
  private readonly mod: FakeSerial;
  private readonly listeners: Record<string, ((x?: unknown) => void)[]> = {};

  constructor(mod: FakeSerial, o: SerialPortOpenOptions) {
    this.mod = mod;
    this.options = o;
  }
  private get firmware(): Firmware | undefined {
    return this.mod.ports.find((p) => p.path === this.options.path)?.firmware;
  }
  private emit(event: string, x?: unknown): void {
    for (const fn of this.listeners[event] ?? []) fn(x);
  }
  on(event: string, fn: (x?: any) => void): unknown {
    (this.listeners[event] ??= []).push(fn);
    return this;
  }
  open(cb: (err?: Error | null) => void): void {
    const err = this.mod.openError ?? (this.mod.ports.some((p) => p.path === this.options.path) ? null : `Error: No such file or directory, cannot open ${this.options.path}`);
    later(() => {
      if (err) return cb(new Error(err));
      this.isOpen = true;
      cb(null);
    });
  }
  write(data: Buffer, cb?: (err?: Error | null) => void): boolean {
    if (!this.isOpen) {
      later(() => cb?.(new Error('Port is not open')));
      return false;
    }
    this.writes.push(Buffer.from(data));
    const reply = this.firmware?.take(Buffer.from(data)) ?? null;
    if (reply) later(() => this.emit('data', reply));
    later(() => cb?.(null));
    return true;
  }
  drain(cb: (err?: Error | null) => void): void {
    later(() => cb(this.isOpen ? null : new Error('Port is not open')));
  }
  flush(cb?: (err?: Error | null) => void): void {
    this.flushed++;
    later(() => cb?.(null));
  }
  close(cb?: (err?: Error | null) => void): void {
    this.isOpen = false;
    later(() => {
      this.emit('close', null);
      cb?.(null);
    });
  }
  /** Pulled out: the port closes under it. */
  unplug(): void {
    this.isOpen = false;
    this.emit('close', Object.assign(new Error('disconnected'), { disconnected: true }));
  }
}

/**
 * The picture a serial panel keeps, as 16-bit values in its own packing,
 * and the pixel counting all of them share: a rectangle's header promises
 * so many bytes, and every write until they have come is pixels.
 */
abstract class RawFirmware implements Firmware {
  readonly width: number;
  readonly height: number;
  readonly fb: Uint16Array;
  /** What it was told, in words: `draw 0,0 320x480`, `brightness 128`. */
  log: string[] = [];
  /** What a real panel would have got wrong. */
  errors: string[] = [];
  private rect: { x: number; y: number; w: number; h: number } | null = null;
  private pending = 0;
  private bytes: number[] = [];
  private filled = 0;
  private readonly bigEndian: boolean;

  constructor(width: number, height: number, bigEndian: boolean) {
    this.width = width;
    this.height = height;
    this.fb = new Uint16Array(width * height);
    this.bigEndian = bigEndian;
  }

  /** Rectangles drawn, in order. */
  draws(): string[] {
    return this.log.filter((l) => l.startsWith('draw '));
  }

  protected expect(x: number, y: number, w: number, h: number): void {
    if (w <= 0 || h <= 0 || x + w > this.width || y + h > this.height) this.errors.push(`a rectangle off the panel: ${x},${y} ${w}x${h}`);
    this.rect = { x, y, w, h };
    this.pending = w * h * 2;
    this.filled = 0;
    this.log.push(`draw ${x},${y} ${w}x${h}`);
  }

  take(data: Buffer): Buffer | null {
    if (this.pending > 0) {
      if (data.length > this.pending) this.errors.push(`a write of ${data.length} bytes with only ${this.pending} pixel bytes left: a command in a pixel transfer`);
      const n = Math.min(this.pending, data.length);
      for (let i = 0; i < n; i++) this.bytes.push(data[i]!);
      this.pending -= n;
      while (this.bytes.length >= 2) {
        const [a, b] = this.bytes.splice(0, 2) as [number, number];
        const r = this.rect!;
        const px = this.filled++;
        const x = r.x + (px % r.w);
        const y = r.y + Math.floor(px / r.w);
        if (x < this.width && y < this.height) this.fb[y * this.width + x] = this.bigEndian ? (a << 8) | b : a | (b << 8);
      }
      return null;
    }
    return this.command(data);
  }

  protected abstract command(data: Buffer): Buffer | null;
}

/** Revision A: 6-byte commands (11 for the orientation), four 10-bit fields and the code; RGB565 little-endian. */
export class RevAFirmware extends RawFirmware {
  /** The answer to the handshake: null for the genuine Turing 3.5″, which says nothing. */
  hello: Buffer | null;

  constructor(o: { width?: number; height?: number; hello?: Buffer | null } = {}) {
    super(o.width ?? 320, o.height ?? 480, false);
    this.hello = o.hello === undefined ? Buffer.alloc(6, 0x01) : o.hello;
  }

  protected command(d: Buffer): Buffer | null {
    if (d.length === 6 && d.every((b) => b === 0x45)) {
      this.log.push('handshake');
      return this.hello;
    }
    const v = d[0]! * 2 ** 32 + d[1]! * 2 ** 24 + d[2]! * 2 ** 16 + d[3]! * 2 ** 8 + d[4]!;
    const x = Math.floor(v / 2 ** 30) & 0x3ff;
    const y = Math.floor(v / 2 ** 20) & 0x3ff;
    const ex = Math.floor(v / 2 ** 10) & 0x3ff;
    const ey = v % 1024;
    const code = d[5];
    if (d.length === 11 && code === 0x79) {
      this.log.push(`orientation ${d[6]! - 100} ${d.readUInt16BE(7)}x${d.readUInt16BE(9)}`);
      return null;
    }
    if (d.length !== 6) {
      this.errors.push(`a write of ${d.length} bytes where a command was due: ${hex(d.subarray(0, 16))}`);
      return null;
    }
    if (code === 0x6d) this.log.push('on');
    else if (code === 0x6c) this.log.push('off');
    else if (code === 0x6e) this.log.push(`brightness ${x}`);
    else if (code === 0xc5) this.expect(x, y, ex - x + 1, ey - y + 1);
    else this.errors.push(`unknown command ${hex(d)}`);
    return null;
  }
}

/** Revision B: 10-byte commands that start and end with their code; RGB565 big-endian. */
export class RevBFirmware extends RawFirmware {
  /** The variant byte it answers the handshake with; null: no answer (not a revision B). */
  variant: number | null;

  constructor(o: { variant?: number | null } = {}) {
    super(320, 480, true);
    this.variant = o.variant === undefined ? 0x11 : o.variant;
  }

  protected command(d: Buffer): Buffer | null {
    if (d.length !== 10 || d[0] !== d[9]) {
      this.errors.push(`not a 10-byte command: ${hex(d.subarray(0, 16))}`);
      return null;
    }
    switch (d[0]) {
      case 0xca:
        this.log.push('handshake');
        return this.variant === null ? null : Buffer.from([0xca, 0x48, 0x45, 0x4c, 0x4c, 0x4f, 0x0a, this.variant, 0x00, 0xca]);
      case 0xcb:
        this.log.push(`orientation ${d[1]}`);
        return null;
      case 0xcc: {
        const [x0, y0, x1, y1] = [d.readUInt16BE(1), d.readUInt16BE(3), d.readUInt16BE(5), d.readUInt16BE(7)];
        this.expect(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
        return null;
      }
      case 0xcd:
        this.log.push(`led ${d[1]},${d[2]},${d[3]}`);
        return null;
      case 0xce:
        this.log.push(`brightness ${d[1]}`);
        return null;
      default:
        this.errors.push(`unknown command ${hex(d)}`);
        return null;
    }
  }
}

/** WeAct Display FS: commands ending in 0x0A, values little-endian; pixels in the packing chosen. */
export class WeActFirmware extends RawFirmware {
  version: string;

  constructor(o: { width?: number; height?: number; order?: PixelOrder; version?: string } = {}) {
    super(o.width ?? 320, o.height ?? 480, (o.order ?? 'rgb565le') !== 'rgb565le');
    this.version = o.version ?? 'V1.0.0.0';
  }

  protected command(d: Buffer): Buffer | null {
    const lengths: Record<number, number> = { 0xc2: 2, 0x02: 3, 0x03: 5, 0x05: 10, 0x04: 12 };
    const len = lengths[d[0]!];
    if (len === undefined || d.length !== len || d[len - 1] !== 0x0a) {
      this.errors.push(`not a command: ${hex(d.subarray(0, 16))}`);
      return null;
    }
    switch (d[0]) {
      case 0xc2:
        this.log.push('version?');
        return Buffer.concat([Buffer.from([0xc2]), Buffer.from(this.version, 'ascii'), Buffer.from([0x0a])]);
      case 0x02:
        this.log.push(`orientation ${d[1]}`);
        return null;
      case 0x03:
        this.log.push(`brightness ${d[1]} fade ${d.readUInt16LE(2)}`);
        return null;
      case 0x05: {
        const [xs, ys, xe, ye] = [d.readUInt16LE(1), d.readUInt16LE(3), d.readUInt16LE(5), d.readUInt16LE(7)];
        this.expect(xs, ys, xe - xs + 1, ye - ys + 1);
        return null;
      }
      default:
        this.log.push(`fill ${hex(d)}`);
        return null;
    }
  }
}

/** A panel's picture for an RGBA frame, in its packing: what the firmware's `fb` should hold. */
export function expected565(rgba: Uint8Array, width: number, height: number, order: PixelOrder): Uint16Array {
  const out = new Uint16Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3]!;
    const over = (v: number) => (a === 255 ? v : ((v * a + 127) / 255) | 0);
    const [r, g, b] = [over(rgba[i * 4]!), over(rgba[i * 4 + 1]!), over(rgba[i * 4 + 2]!)];
    out[i] = order === 'brg565be' ? brg565(r, g, b) : rgb565(r, g, b);
  }
  return out;
}

/* ---------- frames and a device context ---------- */

/** An RGBA frame, painted by `paint(x, y)` → [r, g, b]. */
export function rgbaFrame(width: number, height: number, seq: number, paint: (x: number, y: number) => [number, number, number], changed?: DeviceFrame['changed']): DeviceFrame {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  return { format: 'rgba', width, height, stride: width * 4, data, color: { kind: 'rgb' }, seq, at: 0, ...(changed === undefined ? {} : { changed }) };
}

/** An encoded picture as a frame: only its first bytes need be right for the panels. */
export function pictureFrame(format: 'png' | 'jpeg', width: number, height: number, seq: number, bytes = 1000): DeviceFrame {
  const data = Buffer.alloc(bytes, seq & 0xff);
  if (format === 'png') Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(data);
  else Buffer.from([0xff, 0xd8, 0xff]).copy(data);
  return { format, width, height, stride: 0, data, color: { kind: 'rgb' }, seq, at: 0 };
}

/** What a device's context records: presence, the card, the log. */
export function fakeContext<O>(options: O) {
  const abort = new AbortController();
  const presence: DevicePresence[] = [];
  const statuses: DeviceStatusReport[] = [];
  const logs: string[] = [];
  const ctx = {
    options,
    signal: abort.signal,
    setPresence: (s: DevicePresence) => void presence.push(s),
    setStatus: (s: DeviceStatusReport) => void statuses.push(s),
    log: (m: string) => void logs.push(m),
  };
  const last = () => statuses.at(-1);
  const said = () => {
    const m = last()?.message;
    return typeof m === 'string' ? m : (m?.en ?? '');
  };
  return { ctx, abort, presence, statuses, logs, last, said };
}

/** Lets queued callbacks and promises run (the fakes answer on the next turn). */
export async function settle(turns = 20): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}
