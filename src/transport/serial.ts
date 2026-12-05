/**
 * Serial ports (USB CDC-ACM: the panel's own microcontroller, no UART
 * behind it) through the `serialport` npm package, loaded on demand like
 * libusb. 115200 baud, 8N1, which the panels ignore; no hardware flow
 * control by default (one report of a panel that never asserts CTS).
 *
 * Every write is drained before the next goes, so each command starts a USB
 * transfer of its own: some of these panels take a command only from the
 * start of a transfer and ignore the rest of it.
 *
 * Only the parts of the `serialport` module in use are described here, so
 * the plugin builds and its tests run without it (they pass a fake).
 */
import { PanelError, asPanelError, hintFor, type Transport } from './transport.ts';

/** A port as `SerialPort.list()` describes it. */
export interface PortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  pnpId?: string;
  locationId?: string;
  /** Hex, without 0x; upper or lower case depending on the system. */
  vendorId?: string;
  productId?: string;
}

type Cb = (err?: Error | null) => void;

export interface SerialPortLike {
  open(cb: Cb): void;
  write(data: Buffer, cb?: Cb): boolean;
  drain(cb: Cb): void;
  flush(cb?: Cb): void;
  close(cb?: Cb): void;
  on(event: 'data', fn: (chunk: Buffer) => void): unknown;
  on(event: 'close', fn: (err?: (Error & { disconnected?: boolean }) | null) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
}

export interface SerialPortOpenOptions {
  path: string;
  baudRate: number;
  dataBits: 8;
  stopBits: 1;
  parity: 'none';
  rtscts: boolean;
  autoOpen: false;
}

export interface SerialModuleLike {
  SerialPort: { new (o: SerialPortOpenOptions): SerialPortLike; list(): Promise<PortInfo[]> };
}

/** Loads the `serialport` package on demand. Throws a `PanelError` (`module`) saying how to get it. */
export async function loadSerialport(): Promise<SerialModuleLike> {
  try {
    // An optional dependency, maybe not installed while developing: its own types aren't needed (the parts in use are above).
    // @ts-ignore
    const m = (await import('serialport')) as unknown as { SerialPort?: SerialModuleLike['SerialPort']; default?: { SerialPort?: SerialModuleLike['SerialPort'] } };
    const SerialPort = m.SerialPort ?? m.default?.SerialPort;
    if (typeof SerialPort !== 'function' || typeof SerialPort.list !== 'function') throw new Error('the serialport module has no SerialPort');
    return { SerialPort };
  } catch (err) {
    throw new PanelError(`cannot load the "serialport" package: ${err instanceof Error ? err.message : String(err)}`, 'module', { hint: hintFor('module', 'serial') });
  }
}

const hex = (s: string | undefined): number => (s ? parseInt(s, 16) : NaN);

/** Whether a listed port is the USB device `vid:pid`. */
export const portIs = (p: PortInfo, vid: number, pid: number): boolean => hex(p.vendorId) === vid && hex(p.productId) === pid;

export interface SerialOptions {
  /** RTS/CTS hardware flow control. */
  rtscts?: boolean;
  platform?: NodeJS.Platform;
}

/** One open serial port. */
export class SerialLink implements Transport {
  private readonly port: SerialPortLike;
  private readonly platform: NodeJS.Platform;
  private chunks: Buffer[] = [];
  private buffered = 0;
  private wake: (() => void) | null = null;
  private closed = false;
  private gone: Error | null = null;

  private constructor(port: SerialPortLike, platform: NodeJS.Platform) {
    this.port = port;
    this.platform = platform;
    port.on('data', (chunk) => {
      this.chunks.push(chunk);
      this.buffered += chunk.length;
      this.wake?.();
    });
    port.on('close', (err) => {
      this.closed = true;
      this.gone = err ?? new Error('the port closed');
      this.wake?.();
    });
    // Errors also reach the write or read that hit them; this keeps them from crashing the process.
    port.on('error', (err) => {
      this.gone ??= err;
    });
  }

  static async open(mod: SerialModuleLike, path: string, o: SerialOptions = {}): Promise<SerialLink> {
    const platform = o.platform ?? process.platform;
    const port = new mod.SerialPort({ path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: !!o.rtscts, autoOpen: false });
    const link = new SerialLink(port, platform);
    try {
      await withTimeout(new Promise<void>((resolve, reject) => port.open((e) => (e ? reject(e) : resolve()))), 5000, `opening ${path}`);
    } catch (err) {
      throw asPanelError(err, 'serial', platform);
    }
    return link;
  }

  private check(): void {
    if (this.closed) throw new PanelError(`the serial port closed${this.gone ? `: ${this.gone.message}` : ''}`, 'gone');
  }

  async write(data: Uint8Array, timeoutMs = 5000): Promise<void> {
    this.check();
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    try {
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          this.port.write(buf, (e) => e && reject(e));
          this.port.drain((e) => (e ? reject(e) : resolve()));
        }),
        timeoutMs,
        `writing ${buf.length} bytes`,
      );
    } catch (err) {
      throw asPanelError(err, 'serial', this.platform);
    }
  }

  async read(max: number, timeoutMs: number): Promise<Buffer> {
    this.check();
    const end = Date.now() + timeoutMs;
    while (this.buffered < max && !this.closed) {
      const left = end - Date.now();
      if (left <= 0) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      this.wake = null;
    }
    const all = Buffer.concat(this.chunks);
    const out = all.subarray(0, max);
    const rest = all.subarray(max);
    this.chunks = rest.length ? [Buffer.from(rest)] : [];
    this.buffered = rest.length;
    return Buffer.from(out);
  }

  async discardInput(): Promise<void> {
    this.check();
    await new Promise<void>((resolve) => this.port.flush(() => resolve()));
    this.chunks = [];
    this.buffered = 0;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await withTimeout(new Promise<void>((resolve) => this.port.close(() => resolve())), 2000, 'closing').catch(() => undefined);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new PanelError(`timed out ${what} after ${ms} ms`, 'timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
