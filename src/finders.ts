/**
 * Finding the panels of each kind among what is plugged in, without sending
 * anything to them: by USB id and serial number, as the protocol description
 * says to. WCH's vendor id (1a86) is in countless unrelated devices, so only
 * the exact ids of these panels are looked at, and revisions A and B, which
 * share one, are told apart by serial number or by the screen the person
 * chose (a handshake meant for one is garbage to the other).
 *
 * The native modules are loaded the first time a screen looks; tests pass
 * fakes of them.
 */
import type { Localized } from '@kiosko/sdk';
import type { Finder, Found, Panel } from './panels/panel.ts';
import { says, type Noun } from './i18n.ts';
import { REV_AB_PID, TURZX_COMPANION, TURZX_VENDOR, WCH_VENDOR, WEACT_PID, isRevASerial, isRevBSerial, turzxModelByPid, usbId, type TurzxModel } from './models.ts';
import { loadSerialport, portIs, type PortInfo, type SerialModuleLike } from './transport/serial.ts';
import { asPanelError, troubleOf } from './transport/transport.ts';
import { loadUsb, locationOf, serialOf, type UsbDeviceLike, type UsbModuleLike } from './transport/usb.ts';

/** What finders and panels need from outside: the native modules (fakes in tests) and the system. */
export interface Deps {
  loadUsb?: () => Promise<UsbModuleLike>;
  loadSerialport?: () => Promise<SerialModuleLike>;
  platform?: NodeJS.Platform;
}

/* ---------- Turing USB ---------- */

export const TURZX_NOUN: Noun = { en: 'Turing USB panel', es: 'pantalla Turing USB' };

/**
 * The Turing USB panels plugged in: vendor 1cbe and one of the known
 * product ids (the companion 1cbe:f000 is never touched). `model` other
 * than `auto` keeps only that one's id; `serial` only the one with that
 * serial number, read once per device (it opens it for a moment).
 */
export function turzxFinder(o: { model: string; serial: string }, open: (device: UsbDeviceLike, model: TurzxModel, where: string) => Promise<Panel>, deps: Deps = {}): Finder {
  const wanted = o.serial.trim();
  const serials = new Map<string, string>();
  return {
    lookingFor: wanted ? says.noSerial(TURZX_NOUN, wanted) : says.none(TURZX_NOUN),
    async find(): Promise<Found[]> {
      const usb = await (deps.loadUsb ?? loadUsb)();
      const out: Found[] = [];
      const here = new Set<string>();
      for (const d of usb.getDeviceList()) {
        const { idVendor, idProduct } = d.deviceDescriptor;
        if (idVendor !== TURZX_VENDOR || idProduct === TURZX_COMPANION) continue;
        const model = turzxModelByPid(idProduct);
        if (!model || (o.model !== 'auto' && o.model !== model.id)) continue;
        const loc = locationOf(d);
        const key = `${loc}/${usbId(idVendor, idProduct)}`;
        here.add(key);
        if (wanted) {
          let s = serials.get(key);
          if (s === undefined) {
            const r = await serialOf(d);
            if (r.error) {
              // Without permission to open it nothing else works either: say so. Busy (ours, open already) or gone: next time.
              const trouble = troubleOf(new Error(r.error), deps.platform);
              if (trouble === 'access' || trouble === 'driver') throw asPanelError(new Error(r.error), 'usb', deps.platform);
              continue;
            }
            s = r.serial ?? '';
            serials.set(key, s);
          }
          if (s !== wanted) continue;
        }
        const where = `${usbId(idVendor, idProduct)} on ${loc}`;
        out.push({ key, where, open: () => open(d, model, where) });
      }
      for (const k of serials.keys()) if (!here.has(k)) serials.delete(k);
      return out;
    },
  };
}

/* ---------- the serial panels ---------- */

export interface SerialKind {
  noun: Noun;
  pid: number;
  /** Whether a port of this id may be this kind (not when its serial number says it is the other revision). */
  accepts(p: PortInfo): boolean;
  /** Why a port it doesn't accept isn't used. */
  rejects?(p: PortInfo): Localized;
}

export const REV_A: SerialKind = {
  noun: { en: 'revision A panel (Turing 3.5″, UsbMonitor)', es: 'pantalla de revisión A (Turing 3.5″, UsbMonitor)' },
  pid: REV_AB_PID,
  accepts: (p) => !isRevBSerial(p.serialNumber),
  rejects: (p) => ({
    en: `the panel on ${p.path} has serial number 2017-2-25: it is a revision B (XuanFang 3.5″); give it a screen of that kind`,
    es: `la pantalla de ${p.path} tiene el número de serie 2017-2-25: es de revisión B (XuanFang 3.5″); dale una pantalla de ese tipo`,
  }),
};

export const REV_B: SerialKind = {
  noun: { en: 'revision B panel (XuanFang 3.5″)', es: 'pantalla de revisión B (XuanFang 3.5″)' },
  pid: REV_AB_PID,
  accepts: (p) => !isRevASerial(p.serialNumber),
  rejects: (p) => ({
    en: `the panel on ${p.path} has serial number ${p.serialNumber}: it is a revision A (Turing 3.5″); give it a screen of that kind`,
    es: `la pantalla de ${p.path} tiene el número de serie ${p.serialNumber}: es de revisión A (Turing 3.5″); dale una pantalla de ese tipo`,
  }),
};

export const WEACT: SerialKind = {
  noun: { en: 'WeAct Display FS', es: 'pantalla WeAct Display FS' },
  pid: WEACT_PID,
  accepts: () => true,
};

/** Whether `port` (as the person wrote it) names this listed port: its path, or a /dev/serial/by-id name of it. */
export function samePort(p: PortInfo, port: string): boolean {
  if (port === p.path) return true;
  // Windows: COM ports in any case.
  if (/^com\d+$/i.test(port) && port.toUpperCase() === p.path.toUpperCase()) return true;
  // Linux lists the by-id name as pnpId: /dev/serial/by-id/usb-…-if00 → usb-…-if00.
  const base = port.split('/').pop() ?? port;
  return !!p.pnpId && base === p.pnpId;
}

/**
 * The ports of one kind of serial panel plugged in: WCH's id and the
 * kind's product id, and, when given, the port and the serial number the
 * screen's options name. A port named in the options must still have the
 * kind's USB id: nothing is sent to a device that isn't one of these panels.
 */
export function serialFinder(kind: SerialKind, o: { port: string; serial: string }, open: (p: PortInfo) => Promise<Panel>, deps: Deps = {}): Finder & { readonly aside: Localized | null } {
  const port = o.port.trim();
  const serial = o.serial.trim();
  let aside: Localized | null = null;
  return {
    lookingFor: port ? says.noPort(port) : serial ? says.noSerial(kind.noun, serial) : says.none(kind.noun),
    get aside() {
      return aside;
    },
    async find(): Promise<Found[]> {
      const mod = await (deps.loadSerialport ?? loadSerialport)();
      const ports = await mod.SerialPort.list();
      aside = null;
      let list = ports.filter((p) => portIs(p, WCH_VENDOR, kind.pid));
      if (port) {
        list = list.filter((p) => samePort(p, port));
        const other = !list.length && ports.find((p) => samePort(p, port));
        if (other) {
          const id = other.vendorId && other.productId ? `${other.vendorId}:${other.productId}`.toLowerCase() : null;
          aside = {
            en: `${port} is not a ${kind.noun.en}${id ? ` (its USB id is ${id}, not ${usbId(WCH_VENDOR, kind.pid)})` : ''}; nothing is sent to it`,
            es: `${port} no es una ${kind.noun.es}${id ? ` (su id USB es ${id}, no ${usbId(WCH_VENDOR, kind.pid)})` : ''}; no se le envía nada`,
          };
        }
      }
      if (serial) list = list.filter((p) => p.serialNumber?.trim() === serial);
      const usable = list.filter((p) => kind.accepts(p));
      if (list.length && !usable.length && kind.rejects) aside = kind.rejects(list[0]!);
      return usable.map((p) => ({ key: p.path, where: p.path, open: () => open(p) }));
    },
  };
}
