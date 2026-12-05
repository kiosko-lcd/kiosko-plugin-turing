/**
 * The Turing USB generation ("TURZX1.0", USB 1cbe:00xx): commands as bytes,
 * no I/O. A vendor-class USB device with one bulk OUT and one bulk IN
 * endpoint; every command is a 512-byte packet whose first 504 bytes are a
 * DES-CBC encrypted 500-byte header, and whatever data goes with it (a whole
 * picture, as PNG or JPEG) follows in the same write. The panel answers each
 * command with 512 bytes.
 *
 * Plaintext header (500 bytes, zero but for):
 *   0      command number
 *   2, 3   0x1A 0x6D
 *   4–7    milliseconds since local midnight, little-endian
 *   8…     the command's parameters
 * Encrypted with DES-CBC, key and IV the ASCII "slv3tuzx", padded PKCS #7 to
 * 504 bytes; then 6 zero bytes and 0xA1 0x1A.
 *
 * Only the commands the plugin sends are here. Restart (11), power off (12,
 * stays off until power is cycled), the persisted rotation (13), saving
 * settings to flash (125) and the storage commands are left out on purpose:
 * a screen driver has no business with them, and some can leave a panel in
 * a state only its vendor's app (or a power cycle) gets it out of.
 */
import { Des, pkcs7 } from '../des.ts';

export const PACKET_SIZE = 512;
export const HEADER_SIZE = 500;
export const REPLY_SIZE = 512;
/** Byte 1 of a reply that says it went well. */
export const OK = 200;
/** The largest picture sent in one go: bigger ones time out (the vendor's app has the same limit). */
export const MAX_IMAGE_BYTES = 1_000_000;

export const CMD = {
  /** Answers with the firmware's name (`turzx_0001_0015`). Sent first. */
  sync: 10,
  /** Byte 8: 0–100. */
  brightness: 14,
  /** Bytes 8–11: the JPEG's length, big-endian; the JPEG follows. */
  jpeg: 101,
  /** Bytes 8–11: the PNG's length, big-endian; the PNG follows. */
  png: 102,
  /** Stops a slideshow or video the panel plays from its own storage. */
  stopPlayback: 111,
  /** Byte 8 of the reply is not 0 while it still plays. */
  playbackStatus: 112,
} as const;

const KEY = new TextEncoder().encode('slv3tuzx');
const des = new Des(KEY);

/** Milliseconds since local midnight, as the header carries them. */
export function msSinceMidnight(d: Date): number {
  return ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
}

/** The 500-byte plaintext header of a command; `params` writes from byte 8 on. */
export function header(cmd: number, ms: number, params?: (h: Buffer) => void): Buffer {
  const h = Buffer.alloc(HEADER_SIZE);
  h[0] = cmd;
  h[2] = 0x1a;
  h[3] = 0x6d;
  h.writeUInt32LE(ms >>> 0, 4);
  params?.(h);
  return h;
}

/** The 512 bytes that go on the wire for a header. */
export function seal(plain: Buffer): Buffer {
  if (plain.length !== HEADER_SIZE) throw new Error(`a header is ${HEADER_SIZE} bytes, not ${plain.length}`);
  const out = Buffer.alloc(PACKET_SIZE);
  out.set(des.encryptCbc(pkcs7(plain), KEY), 0);
  out[510] = 0xa1;
  out[511] = 0x1a;
  return out;
}

/** The plaintext header of a packet (for tests, and for the simulated panel in them). Throws on a packet that isn't one. */
export function unseal(packet: Uint8Array): Buffer {
  if (packet.length < PACKET_SIZE || packet[510] !== 0xa1 || packet[511] !== 0x1a) throw new Error('not a command packet');
  const plain = des.decryptCbc(packet.subarray(0, 504), KEY);
  return Buffer.from(plain.subarray(0, HEADER_SIZE));
}

export const command = (cmd: number, ms: number, params?: (h: Buffer) => void): Buffer => seal(header(cmd, ms, params));

export const syncPacket = (ms: number): Buffer => command(CMD.sync, ms);

/** Brightness 0–100 (the vendor's own range). */
export const brightnessPacket = (level: number, ms: number): Buffer =>
  command(CMD.brightness, ms, (h) => {
    h[8] = Math.max(0, Math.min(100, Math.round(level)));
  });

export const stopPlaybackPacket = (ms: number): Buffer => command(CMD.stopPlayback, ms);
export const playbackStatusPacket = (ms: number): Buffer => command(CMD.playbackStatus, ms);

/** A picture to show now: the packet and the picture, as one write. */
export function imageWrite(kind: 'png' | 'jpeg', image: Uint8Array, ms: number): Buffer {
  if (image.length > MAX_IMAGE_BYTES) throw new Error(`a ${kind.toUpperCase()} of ${image.length} bytes is over the panel's ${MAX_IMAGE_BYTES}`);
  const p = command(kind === 'png' ? CMD.png : CMD.jpeg, ms, (h) => h.writeUInt32BE(image.length, 8));
  return Buffer.concat([p, image]);
}

export interface Reply {
  /** Byte 0 echoes the command. */
  echoes: boolean;
  /** Byte 1 is 200. */
  ok: boolean;
  status: number;
}

export function parseReply(reply: Uint8Array, cmd: number): Reply {
  return { echoes: reply.length > 0 && reply[0] === cmd, ok: reply.length > 1 && reply[1] === OK, status: reply[1] ?? -1 };
}

/** The firmware's name in a sync reply: bytes 8–39, up to the first NUL, printable ASCII only. */
export function parseFirmware(reply: Uint8Array): string | null {
  const field = reply.subarray(8, 40);
  const end = field.indexOf(0);
  const s = Buffer.from(field.subarray(0, end < 0 ? field.length : end)).toString('latin1');
  return /^[\x20-\x7e]+$/.test(s) ? s : null;
}

/** Whether the panel still plays from its own storage, by a playback-status reply. */
export const stillPlaying = (reply: Uint8Array): boolean => (reply[8] ?? 0) !== 0;
