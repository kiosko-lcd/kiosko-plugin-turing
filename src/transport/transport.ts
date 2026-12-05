/**
 * What the panel code needs from a link to a panel, whatever it is (a USB
 * bulk pipe through libusb, a serial port), and what can go wrong with it,
 * said in words a person can act on. The tests drive the panels through
 * fakes of this.
 */
import type { Localized } from '@kiosko/sdk';

export interface Transport {
  /** Writes all of `data` as one write; resolves once it has left (drained). Rejects on a timeout or a device that is gone. */
  write(data: Uint8Array, timeoutMs?: number): Promise<void>;
  /** Up to `max` bytes: what arrives within `timeoutMs`; an empty buffer when nothing does. */
  read(max: number, timeoutMs: number): Promise<Buffer>;
  /** Drops what came in and wasn't read. */
  discardInput(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Kinds of trouble:
 *   - `module`: the native module (`usb`, `serialport`) didn't load;
 *   - `access`: no permission to open it (udev rule, dialout group);
 *   - `driver`: Windows has no WinUSB driver on it;
 *   - `busy`: another program holds it;
 *   - `gone`: unplugged;
 *   - `timeout`: it stopped answering or taking data;
 *   - `protocol`: it answered something else than this kind of panel would;
 *   - `refused`: it said no to one frame (the link is fine);
 *   - `size`: the frame isn't the panel's size;
 *   - `other`.
 */
export type Trouble = 'module' | 'access' | 'driver' | 'busy' | 'gone' | 'timeout' | 'protocol' | 'refused' | 'size' | 'other';

export class PanelError extends Error {
  override name = 'PanelError';
  readonly trouble: Trouble;
  /** Whether the link is to be closed and opened again. */
  readonly fatal: boolean;
  /** What the person can do about it, in their language. */
  readonly hint: Localized | undefined;

  constructor(message: string, trouble: Trouble, o: { fatal?: boolean; hint?: Localized } = {}) {
    super(message);
    this.trouble = trouble;
    this.fatal = o.fatal ?? !['refused', 'size'].includes(trouble);
    this.hint = o.hint;
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The kind of trouble behind an error of libusb or of the serial port. */
export function troubleOf(err: unknown, platform: NodeJS.Platform = process.platform): Trouble {
  if (err instanceof PanelError) return err.trouble;
  const m = messageOf(err);
  const e = err as { errno?: number; code?: string; disconnected?: boolean };
  if (e?.disconnected) return 'gone';
  const usb = /LIBUSB_ERROR_([A-Z_]+)/.exec(m)?.[1];
  if (usb) {
    if (usb === 'ACCESS') return 'access';
    if (usb === 'BUSY') return 'busy';
    if (usb === 'NOT_SUPPORTED') return platform === 'win32' ? 'driver' : 'other';
    if (usb === 'NO_DEVICE' || usb === 'NOT_FOUND') return 'gone';
    if (usb === 'TIMEOUT') return 'timeout';
    return 'other';
  }
  // Windows says "Access denied" when another program has the port open.
  if (platform === 'win32' && /access (is )?denied/i.test(m)) return 'busy';
  if (/permission denied|EACCES|operation not permitted/i.test(m)) return 'access';
  if (/EBUSY|resource busy|cannot lock port|resource temporarily unavailable/i.test(m)) return 'busy';
  if (/ENOENT|no such file|file not found|cannot find the file|ENXIO|no such device|EIO|input\/output error|port is not open|disconnected/i.test(m)) return 'gone';
  if (/timed? ?out/i.test(m)) return 'timeout';
  return 'other';
}

/** A `PanelError` for any error, with its kind and what to do about it. */
export function asPanelError(err: unknown, link: 'usb' | 'serial', platform: NodeJS.Platform = process.platform): PanelError {
  if (err instanceof PanelError) return err;
  const trouble = troubleOf(err, platform);
  return new PanelError(messageOf(err), trouble, { hint: hintFor(trouble, link, platform) });
}

/** What a person can do about each kind of trouble, where there is something. */
export function hintFor(trouble: Trouble, link: 'usb' | 'serial', platform: NodeJS.Platform = process.platform): Localized | undefined {
  switch (trouble) {
    case 'access':
      if (platform !== 'linux') return undefined;
      return link === 'usb'
        ? { en: 'no permission to open it: add the udev rule from the plugin\'s README, then unplug it and plug it in again', es: 'sin permiso para abrirla: añade la regla de udev del README del plugin y desenchúfala y vuelve a enchufarla' }
        : { en: 'no permission to open the serial port: add your user to the dialout group (uucp on Arch) and log in again', es: 'sin permiso para abrir el puerto serie: añade tu usuario al grupo dialout (uucp en Arch) y vuelve a iniciar sesión' };
    case 'driver':
      return { en: 'Windows has no WinUSB driver on it: install it once with Zadig (see the plugin\'s README)', es: 'Windows no tiene el controlador WinUSB en ella: instálalo una vez con Zadig (mira el README del plugin)' };
    case 'busy':
      return { en: 'another program has it open (the vendor\'s app, another Kiosko): close it', es: 'otro programa la tiene abierta (la aplicación del fabricante, otro Kiosko): ciérralo' };
    case 'timeout':
      return { en: 'the panel stopped answering: if it goes on, unplug it and plug it in again', es: 'la pantalla dejó de responder: si sigue así, desenchúfala y vuelve a enchufarla' };
    case 'module':
      return { en: 'the plugin\'s native module didn\'t load: reinstall the plugin', es: 'no se cargó el módulo nativo del plugin: reinstala el plugin' };
    default:
      return undefined;
  }
}

/** A pause, for the panels that want one between commands. */
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
