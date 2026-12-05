/**
 * USB bulk transfers through libusb (the `usb` npm package), the way
 * Kiosko's own USB panel code does it (packages/usb-ly): the module is
 * loaded on demand, so a missing or broken native module never breaks
 * anything but the screens that need it, and says why; the kernel's driver
 * is detached on Linux while the panel is used and given back after.
 *
 * Only the parts of the `usb` module this file uses are described here, so
 * the plugin builds and its tests run without it (they pass a fake).
 */
import { PanelError, asPanelError, hintFor, type Transport } from './transport.ts';

/* ---------- the parts of the `usb` module in use ---------- */

type Callback<T = void> = (err?: Error | null, value?: T) => void;

export interface UsbEndpointLike {
  direction: 'in' | 'out';
  /** 2: bulk. */
  transferType: number;
  address: number;
  /** Milliseconds for the next transfers; 0 is forever. */
  timeout: number;
  transfer(dataOrLength: Buffer | number, cb: (err?: Error | null, data?: Buffer | number) => void): unknown;
}

export interface UsbInterfaceLike {
  endpoints: UsbEndpointLike[];
  isKernelDriverActive(): boolean;
  detachKernelDriver(): void;
  attachKernelDriver(): void;
  claim(): void;
  release(closeEndpoints: boolean, cb: Callback): void;
}

export interface UsbDeviceLike {
  deviceDescriptor: { idVendor: number; idProduct: number; iSerialNumber: number };
  busNumber: number;
  deviceAddress: number;
  configDescriptor?: { bConfigurationValue: number } | null;
  open(): void;
  close(): void;
  setConfiguration(value: number, cb: Callback): void;
  interface(n: number): UsbInterfaceLike;
  getStringDescriptor(index: number, cb: Callback<string>): void;
}

export interface UsbModuleLike {
  getDeviceList(): UsbDeviceLike[];
}

const BULK = 2;

/** Loads libusb on demand. Throws a `PanelError` (`module`) saying how to get it. */
export async function loadUsb(): Promise<UsbModuleLike> {
  try {
    // An optional dependency, maybe not installed while developing: its own types aren't needed (the parts in use are above).
    // @ts-ignore
    const m = (await import('usb')) as unknown as { getDeviceList?: unknown; usb?: UsbModuleLike; default?: UsbModuleLike };
    const mod = typeof m.getDeviceList === 'function' ? (m as unknown as UsbModuleLike) : typeof m.default?.getDeviceList === 'function' ? m.default : m.usb;
    if (!mod || typeof mod.getDeviceList !== 'function') throw new Error('the usb module has no getDeviceList');
    return mod;
  } catch (err) {
    throw new PanelError(`cannot load the "usb" package (libusb): ${err instanceof Error ? err.message : String(err)}`, 'module', { hint: hintFor('module', 'usb') });
  }
}

const call = <T>(fn: (cb: Callback<T>) => void): Promise<T> => new Promise((resolve, reject) => fn((err, value) => (err ? reject(err) : resolve(value as T))));

/** Where a device is plugged: `bus-address` (changes when it is plugged in again). */
export const locationOf = (d: UsbDeviceLike): string => `${d.busNumber}-${d.deviceAddress}`;

/** The device's USB serial number, opening it for a moment; undefined when it has none or it can't be read. */
export async function serialOf(d: UsbDeviceLike): Promise<{ serial?: string; error?: string }> {
  const index = d.deviceDescriptor.iSerialNumber;
  if (!index) return {};
  try {
    d.open();
    try {
      const s = await call<string | undefined>((cb) => d.getStringDescriptor(index, (e, v) => cb(e ?? null, v)));
      return s?.trim() ? { serial: s.trim() } : {};
    } finally {
      d.close();
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const isTimeout = (err: unknown): boolean => /LIBUSB_ERROR_TIMEOUT|LIBUSB_TRANSFER_TIMED_OUT/.test(err instanceof Error ? err.message : String(err)) || (err as { errno?: number })?.errno === -7;

export interface BulkOptions {
  /** The interface to claim. */
  iface: number;
  /** Endpoint addresses; the interface's first bulk OUT and IN when not given. */
  out?: number;
  in?: number;
  platform?: NodeJS.Platform;
}

/** One claimed interface of one device, written to and read from in bulk. */
export class UsbBulk implements Transport {
  private readonly device: UsbDeviceLike;
  private readonly iface: UsbInterfaceLike;
  private readonly out: UsbEndpointLike;
  private readonly inp: UsbEndpointLike | undefined;
  private readonly detached: boolean;
  private closed = false;

  private constructor(device: UsbDeviceLike, iface: UsbInterfaceLike, out: UsbEndpointLike, inp: UsbEndpointLike | undefined, detached: boolean) {
    this.device = device;
    this.iface = iface;
    this.out = out;
    this.inp = inp;
    this.detached = detached;
  }

  static async open(device: UsbDeviceLike, o: BulkOptions): Promise<UsbBulk> {
    const platform = o.platform ?? process.platform;
    try {
      device.open();
    } catch (err) {
      throw asPanelError(err, 'usb', platform);
    }
    let iface: UsbInterfaceLike | undefined;
    let detached = false;
    try {
      // Setting the configuration it already has can reset the device on some systems: only when it isn't 1.
      if (device.configDescriptor?.bConfigurationValue !== 1) await call<void>((cb) => device.setConfiguration(1, (e) => cb(e ?? null)));
      iface = device.interface(o.iface);
      if (platform === 'linux' && iface.isKernelDriverActive()) {
        iface.detachKernelDriver();
        detached = true;
      }
      iface.claim();
      const bulk = iface.endpoints.filter((e) => e.transferType === BULK);
      const out = bulk.find((e) => e.direction === 'out' && (o.out === undefined || e.address === o.out));
      const inp = bulk.find((e) => e.direction === 'in' && (o.in === undefined || e.address === o.in));
      if (!out) throw new PanelError(`interface ${o.iface} has no bulk OUT endpoint${o.out === undefined ? '' : ` 0x${o.out.toString(16)}`}`, 'protocol');
      return new UsbBulk(device, iface, out, inp, detached);
    } catch (err) {
      try {
        if (iface && detached) iface.attachKernelDriver();
      } catch {
        /* the kernel takes it back on replug */
      }
      try {
        device.close();
      } catch {
        /* already gone */
      }
      throw asPanelError(err, 'usb', platform);
    }
  }

  async write(data: Uint8Array, timeoutMs = 5000): Promise<void> {
    if (this.closed) throw new PanelError('the USB link is closed', 'gone');
    this.out.timeout = timeoutMs;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    try {
      await call<number>((cb) => this.out.transfer(buf, (e, n) => cb(e ?? null, n as number)));
    } catch (err) {
      throw asPanelError(err, 'usb');
    }
  }

  async read(max: number, timeoutMs: number): Promise<Buffer> {
    if (this.closed) throw new PanelError('the USB link is closed', 'gone');
    if (!this.inp) return Buffer.alloc(0);
    this.inp.timeout = Math.max(1, timeoutMs);
    try {
      return await call<Buffer>((cb) => this.inp!.transfer(max, (e, d) => cb(e ?? null, (d as Buffer | undefined) ?? Buffer.alloc(0))));
    } catch (err) {
      if (isTimeout(err)) return Buffer.alloc(0);
      throw asPanelError(err, 'usb');
    }
  }

  async discardInput(): Promise<void> {
    // Whatever is waiting comes in short reads; a handful at most.
    for (let i = 0; i < 16; i++) if ((await this.read(512, 5)).length === 0) return;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await call<void>((cb) => this.iface.release(true, (e) => cb(e ?? null)));
    } catch {
      /* already gone */
    }
    try {
      if (this.detached) this.iface.attachKernelDriver();
    } catch {
      /* the kernel takes it back on replug */
    }
    try {
      this.device.close();
    } catch {
      /* unplugged */
    }
  }
}
