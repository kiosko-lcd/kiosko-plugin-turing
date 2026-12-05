/**
 * The encoders against the byte values and worked examples of the protocol
 * description (sections 3, 4, 7 and 8), byte for byte.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from './rev-a.ts';
import * as B from './rev-b.ts';
import * as W from './weact.ts';
import * as T from './turzx.ts';

const bytes = (s: string) => [...Buffer.from(s.replace(/\s+/g, ''), 'hex')];

/* ---------- revision A ---------- */

test('revision A: the 6-byte commands, as in the worked examples', () => {
  // Full screen in portrait 320×480 and in landscape 480×320.
  assert.deepEqual([...A.drawHeader({ x: 0, y: 0, w: 320, h: 480 })], bytes('00 00 04 FD DF C5'));
  assert.deepEqual([...A.command(A.CODE.draw, 0, 0, 479, 319)], bytes('00 00 07 7D 3F C5'));
  // Brightness 127 in the x field.
  assert.deepEqual([...A.command(A.CODE.brightness, 127)], bytes('1F C0 00 00 00 6E'));
  // Every field reaches its bits: x=1023 fills the top 10 bits, ey=1023 the last 10.
  assert.deepEqual([...A.command(0x00, 1023, 0, 0, 0)], bytes('FF C0 00 00 00 00'));
  assert.deepEqual([...A.command(0x00, 0, 1023, 0, 0)], bytes('00 3F F0 00 00 00'));
  assert.deepEqual([...A.command(0x00, 0, 0, 1023, 0)], bytes('00 00 0F FC 00 00'));
  assert.deepEqual([...A.command(0x00, 0, 0, 0, 1023)], bytes('00 00 00 03 FF 00'));
  assert.throws(() => A.command(A.CODE.draw, 1024), /0-1023/);
  // A rectangle: x=10..19, y=20..29.
  assert.deepEqual([...A.drawHeader({ x: 10, y: 20, w: 10, h: 10 })], [...A.command(0xc5, 10, 20, 19, 29)]);
});

test('revision A: handshake, on, off, brightness (inverted) and orientation', () => {
  assert.deepEqual([...A.handshake()], [0x45, 0x45, 0x45, 0x45, 0x45, 0x45]);
  assert.deepEqual([...A.screenOn()], bytes('00 00 00 00 00 6D'));
  assert.deepEqual([...A.screenOff()], bytes('00 00 00 00 00 6C'));
  // 0 = brightest, 255 = darkest.
  assert.deepEqual([...A.brightness(100)], [...A.command(0x6e, 0)]);
  assert.deepEqual([...A.brightness(0)], [...A.command(0x6e, 255)]);
  assert.deepEqual([...A.brightness(50)], [...A.command(0x6e, 127)]);
  // 11 bytes: zeros, 0x79, 100 + orientation, width and height big-endian.
  assert.deepEqual([...A.orientation(0, 320, 480)], bytes('00 00 00 00 00 79 64 01 40 01 E0'));
  assert.deepEqual([...A.orientation(2, 480, 320)], bytes('00 00 00 00 00 79 66 01 E0 01 40'));
});

test('revision A: the handshake\'s answer says the size; silence is the genuine Turing 3.5″', () => {
  assert.deepEqual(A.parseHandshake(new Uint8Array(0)), { model: '3.5', silent: true });
  assert.deepEqual(A.parseHandshake(Uint8Array.of(1, 1, 1, 1, 1, 1)), { model: '3.5', silent: false });
  assert.deepEqual(A.parseHandshake(Uint8Array.of(2, 2, 2, 2, 2, 2)), { model: '5', silent: false });
  assert.deepEqual(A.parseHandshake(Uint8Array.of(3, 3, 3, 3, 3, 3)), { model: '7', silent: false });
  // Something else (a revision B's framed answer, garbage): not revision A.
  assert.equal(A.parseHandshake(Uint8Array.from(bytes('CA 48 45 4C 4C 4F 0A 11 00 CA'))), null);
  assert.equal(A.parseHandshake(Uint8Array.of(1, 1, 1)), null);
  assert.equal(A.parseHandshake(Uint8Array.of(4, 4, 4, 4, 4, 4)), null);
});

/* ---------- revision B ---------- */

test('revision B: 10-byte commands framed by their code', () => {
  assert.deepEqual([...B.handshake()], bytes('CA 48 45 4C 4C 4F 00 00 00 CA'));
  assert.deepEqual([...B.orientation(false)], bytes('CB 00 00 00 00 00 00 00 00 CB'));
  assert.deepEqual([...B.orientation(true)], bytes('CB 01 00 00 00 00 00 00 00 CB'));
  // Full screen 320×480: corners (0,0)-(319,479), big-endian.
  assert.deepEqual([...B.drawHeader({ x: 0, y: 0, w: 320, h: 480 })], bytes('CC 00 00 00 00 01 3F 01 DF CC'));
  assert.deepEqual([...B.drawHeader({ x: 300, y: 2, w: 20, h: 1 })], bytes('CC 01 2C 00 02 01 3F 00 02 CC'));
  assert.deepEqual([...B.led(255, 128, 0)], bytes('CD FF 80 00 00 00 00 00 00 CD'));
});

test('revision B: the variant byte decides LEDs and brightness', () => {
  const v11 = B.parseHandshake(Uint8Array.from(bytes('CA 48 45 4C 4C 4F 0A 11 00 CA')));
  assert.deepEqual(v11, { code: 0x11, leds: false, levels: true });
  // Junk before it (an echo, a stray byte) is skipped.
  assert.deepEqual(B.parseHandshake(Uint8Array.from(bytes('00 45 CA 48 45 4C 4C 4F 0A 02 00 CA'))), { code: 0x02, leds: true, levels: false });
  assert.deepEqual(B.parseHandshake(Uint8Array.from(bytes('CA 48 45 4C 4C 4F 0A 12 00 CA'))), { code: 0x12, leds: true, levels: true });
  assert.deepEqual(B.parseHandshake(Uint8Array.from(bytes('CA 48 45 4C 4C 4F 0A 33 00 CA'))), { code: 0x33, unknown: true });
  assert.equal(B.parseHandshake(new Uint8Array(0)), null);
  assert.equal(B.parseHandshake(Uint8Array.of(1, 1, 1, 1, 1, 1)), null);
  // 0x11/0x12: 0-255, 255 brightest. 0x01/0x02: 0 full, 1 off.
  assert.deepEqual([...B.brightness({ code: 0x11, leds: false, levels: true }, 100)], bytes('CE FF 00 00 00 00 00 00 00 CE'));
  assert.deepEqual([...B.brightness({ code: 0x11, leds: false, levels: true }, 0)], bytes('CE 00 00 00 00 00 00 00 00 CE'));
  assert.deepEqual([...B.brightness({ code: 0x01, leds: false, levels: false }, 40)], bytes('CE 00 00 00 00 00 00 00 00 CE'));
  assert.deepEqual([...B.brightness({ code: 0x01, leds: false, levels: false }, 0)], bytes('CE 01 00 00 00 00 00 00 00 CE'));
});

/* ---------- WeAct ---------- */

test('WeAct: the vendor\'s commands, 16-bit values little-endian, ending in 0x0A', () => {
  assert.deepEqual([...W.setOrientation(0)], bytes('02 00 0A'));
  assert.deepEqual([...W.setOrientation(2)], bytes('02 02 0A'));
  assert.deepEqual([...W.setBrightness(255, 1000)], bytes('03 FF E8 03 0A'));
  assert.deepEqual([...W.brightnessPercent(0)], bytes('03 00 00 00 0A'));
  // The example: FULL over a landscape 3.5″ (480×320), colour cl ch = 0x1234.
  assert.deepEqual([...W.full({ x: 0, y: 0, w: 480, h: 320 }, 0x1234)], bytes('04 00 00 00 00 DF 01 3F 01 34 12 0A'));
  assert.equal(W.full({ x: 0, y: 0, w: 1, h: 1 }, 0).length, 12);
  assert.deepEqual([...W.bitmapHeader({ x: 0, y: 0, w: 320, h: 480 })], bytes('05 00 00 00 00 3F 01 DF 01 0A'));
  assert.equal(W.bitmapHeader({ x: 5, y: 6, w: 7, h: 8 }).length, 10);
  assert.deepEqual([...W.readVersion()], bytes('C2 0A'));
});

test('WeAct: a text answer is found among other answers', () => {
  const version = Buffer.from('C2' + Buffer.from('V1.0.0.0').toString('hex') + '0A', 'hex');
  assert.equal(W.parseText(version, 0xc2), 'V1.0.0.0');
  // A humidity report (0x86 …) before it is skipped.
  const both = Buffer.concat([Buffer.from('86 10 09 88 13 0A'.replace(/ /g, ''), 'hex'), version]);
  assert.equal(W.parseText(both, 0xc2), 'V1.0.0.0');
  assert.equal(W.parseText(Buffer.from('C2 41 42'.replace(/ /g, ''), 'hex'), 0xc2), null, 'not ended');
  assert.equal(W.parseText(new Uint8Array(0), 0xc2), null);
});

/* ---------- Turing USB ---------- */

test('Turing USB: a command packet is 512 bytes, the DES-CBC header then 6 zeros and A1 1A', () => {
  const ms = 12 * 3_600_000 + 34 * 60_000 + 56_789;
  const p = T.syncPacket(ms);
  assert.equal(p.length, 512);
  assert.deepEqual([...p.subarray(504)], [0, 0, 0, 0, 0, 0, 0xa1, 0x1a]);
  const h = T.unseal(p);
  assert.equal(h.length, 500);
  assert.deepEqual([h[0], h[1], h[2], h[3]], [10, 0, 0x1a, 0x6d]);
  assert.equal(h.readUInt32LE(4), ms);
  assert.ok(h.subarray(8).every((b) => b === 0), 'no parameters');
});

test('Turing USB: the ciphertext is DES-CBC of the PKCS #7 padded header, key and IV "slv3tuzx"', async () => {
  const { Des, pkcs7 } = await import('../des.ts');
  const key = new TextEncoder().encode('slv3tuzx');
  const plain = T.header(T.CMD.brightness, 1234, (h) => (h[8] = 77));
  const padded = pkcs7(plain);
  assert.equal(padded.length, 504);
  assert.deepEqual([...padded.subarray(500)], [4, 4, 4, 4]);
  const expect = new Des(key).encryptCbc(padded, key);
  const p = T.brightnessPacket(77, 1234);
  assert.deepEqual([...p.subarray(0, 504)], [...expect]);
  // Decrypting the wire bytes gives back the padding too.
  assert.deepEqual([...new Des(key).decryptCbc(p.subarray(0, 504), key).subarray(496)], [0, 0, 0, 0, 4, 4, 4, 4]);
});

test('Turing USB: parameters, pictures and replies', () => {
  assert.equal(T.unseal(T.brightnessPacket(64, 0))[8], 64);
  assert.equal(T.unseal(T.brightnessPacket(250, 0))[8], 100, 'clamped to the vendor\'s 0-100');
  assert.equal(T.unseal(T.stopPlaybackPacket(0))[0], 111);
  assert.equal(T.unseal(T.playbackStatusPacket(0))[0], 112);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const w = T.imageWrite('png', png, 99);
  assert.equal(w.length, 512 + png.length);
  const h = T.unseal(w);
  assert.equal(h[0], 102);
  assert.equal(h.readUInt32BE(8), png.length);
  assert.deepEqual(w.subarray(512), png, 'the picture follows the packet in the same write');
  assert.equal(T.unseal(T.imageWrite('jpeg', Buffer.from([0xff, 0xd8]), 0))[0], 101);
  assert.throws(() => T.imageWrite('png', Buffer.alloc(T.MAX_IMAGE_BYTES + 1), 0), /over the panel/);
  // Replies: byte 0 echoes, byte 1 = 200 is success.
  const reply = Buffer.alloc(512);
  reply[0] = 102;
  reply[1] = 200;
  assert.deepEqual(T.parseReply(reply, 102), { echoes: true, ok: true, status: 200 });
  assert.deepEqual(T.parseReply(reply, 101), { echoes: false, ok: true, status: 200 });
  assert.deepEqual(T.parseReply(new Uint8Array(0), 10), { echoes: false, ok: false, status: -1 });
  // The firmware's name, NUL-terminated at byte 8.
  const sync = Buffer.alloc(512);
  sync[0] = 10;
  sync[1] = 200;
  sync.write('turzx_0001_0015', 8, 'latin1');
  assert.equal(T.parseFirmware(sync), 'turzx_0001_0015');
  assert.equal(T.parseFirmware(Buffer.alloc(512)), null);
  const playing = Buffer.alloc(512);
  playing[8] = 1;
  assert.equal(T.stillPlaying(playing), true);
  assert.equal(T.stillPlaying(Buffer.alloc(512)), false);
  assert.throws(() => T.unseal(Buffer.alloc(512)), /not a command packet/);
});

test('Turing USB: milliseconds since local midnight', () => {
  assert.equal(T.msSinceMidnight(new Date(2026, 11, 5, 0, 0, 0, 0)), 0);
  assert.equal(T.msSinceMidnight(new Date(2026, 11, 5, 23, 59, 59, 999)), 86_399_999);
  assert.equal(T.msSinceMidnight(new Date(2026, 11, 5, 1, 2, 3, 4)), 3_723_004);
});
