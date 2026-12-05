/**
 * The panels this plugin knows, by USB id: their native size (the way the
 * panel stores its picture, which Kiosko turns frames to) and how to tell
 * the ones that share an id apart. Facts from the protocol description the
 * plugin is written from (see NOTICE); none of these has been checked on a
 * real panel yet.
 */

/* ---------- Turing USB ("TURZX1.0") ---------- */

export const TURZX_VENDOR = 0x1cbe;
/** A second device on the same internal hub ("USB-Daemon"). Not a screen: never opened. */
export const TURZX_COMPANION = 0xf000;

export interface TurzxModel {
  /** The option value: the diagonal in inches. */
  id: string;
  pid: number;
  /** Native size: always portrait (a bar is a tall panel turned on its side). */
  width: number;
  height: number;
  name: string;
}

export const TURZX_MODELS: readonly TurzxModel[] = [
  { id: '2.8', pid: 0x0028, width: 480, height: 480, name: 'Turing 2.8″ round' },
  { id: '4.6', pid: 0x0046, width: 320, height: 960, name: 'Turing 4.6″' },
  { id: '5.2', pid: 0x0050, width: 720, height: 1280, name: 'Turing 5.2″' },
  { id: '8', pid: 0x0080, width: 800, height: 1280, name: 'Turing 8″' },
  { id: '8.8', pid: 0x0088, width: 480, height: 1920, name: 'Turing 8.8″' },
  { id: '9.2', pid: 0x0092, width: 462, height: 1920, name: 'Turing 9.2″' },
  { id: '12.3', pid: 0x0123, width: 720, height: 1920, name: 'Turing 12.3″' },
];

export const turzxModelByPid = (pid: number): TurzxModel | undefined => TURZX_MODELS.find((m) => m.pid === pid);

/* ---------- the serial panels ---------- */

/** WCH (QinHeng): the vendor of the microcontrollers in revisions A and B and in the WeAct panels, and of countless unrelated devices. */
export const WCH_VENDOR = 0x1a86;
/** Revisions A and B share it: told apart by serial number, or by the person choosing. */
export const REV_AB_PID = 0x5722;
export const WEACT_PID = 0xfe0c;

/** USB serial numbers known to belong to revision A (the Turing 3.5″). */
export const isRevASerial = (s: string | undefined): boolean => !!s && /^USB35INCHIPS(V2)?$/.test(s.trim());
/** The USB serial number of revision B (XuanFang). */
export const isRevBSerial = (s: string | undefined): boolean => s?.trim() === '2017-2-25';

export interface PanelSize {
  id: string;
  width: number;
  height: number;
  name: string;
}

/** Revision A: the Turing 3.5″ and the UsbMonitor look-alikes, which say their size in the handshake. */
export const REV_A_MODELS: readonly PanelSize[] = [
  { id: '3.5', width: 320, height: 480, name: 'Turing / UsbMonitor 3.5″' },
  { id: '5', width: 480, height: 800, name: 'UsbMonitor 5″' },
  { id: '7', width: 600, height: 1024, name: 'UsbMonitor 7″' },
];

export const REV_B_SIZE: PanelSize = { id: '3.5', width: 320, height: 480, name: 'XuanFang 3.5″' };

/** WeAct Studio Display FS V1: the serial number's first two letters say which. */
export const WEACT_MODELS: readonly (PanelSize & { serialPrefix: string })[] = [
  { id: '3.5', width: 320, height: 480, name: 'WeAct Display FS 3.5″', serialPrefix: 'AB' },
  { id: '0.96', width: 80, height: 160, name: 'WeAct Display FS 0.96″', serialPrefix: 'AD' },
];

export const weactModelBySerial = (s: string | undefined) => WEACT_MODELS.find((m) => !!s && s.trim().toUpperCase().startsWith(m.serialPrefix));

/** `1cbe:0088`. */
export const usbId = (vid: number, pid: number): string => `${vid.toString(16).padStart(4, '0')}:${pid.toString(16).padStart(4, '0')}`;
