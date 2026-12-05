import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Des, pkcs7 } from './des.ts';

const hex = (s: string) => Uint8Array.from(Buffer.from(s.replace(/\s+/g, ''), 'hex'));
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex').toUpperCase();

/**
 * Known-answer tests published with the standards:
 *   - NIST SP 800-17 (1998), Appendix A: the variable-plaintext (A.1),
 *     variable-key (A.2), permutation-operation (A.3) and substitution-table
 *     (A.4) tests, a few rows of each;
 *   - FIPS PUB 81 (1980), Appendix B: "Now is the time for all " under key
 *     0123456789ABCDEF, in ECB and in CBC with IV 1234567890ABCDEF.
 */
const ECB: [key: string, plain: string, cipher: string][] = [
  // A.1, key 01…01: one plaintext bit at a time.
  ['0101010101010101', '8000000000000000', '95F8A5E5DD31D900'],
  ['0101010101010101', '4000000000000000', 'DD7F121CA5015619'],
  ['0101010101010101', '2000000000000000', '2E8653104F3834EA'],
  ['0101010101010101', '1000000000000000', '4BD388FF6CD81D4F'],
  // A.2, plaintext 0: one key bit at a time.
  ['8001010101010101', '0000000000000000', '95A8D72813DAA94D'],
  ['4001010101010101', '0000000000000000', '0EEC1487DD8C26D5'],
  ['2001010101010101', '0000000000000000', '7AD16FFB79C45926'],
  // A.3 and A.4.
  ['1046913489980131', '0000000000000000', '88D55E54F54C97B4'],
  ['7CA110454A1A6E57', '01A1D6D039776742', '690F5B0D9A26939B'],
  ['0131D9619DC1376E', '5CD54CA83DEF57DA', '7A389D10354BD271'],
  // FIPS 81, ECB: "Now is t".
  ['0123456789ABCDEF', '4E6F772069732074', '3FA40E8A984D4815'],
];

test('DES: the published known answers, both ways', () => {
  for (const [key, plain, cipher] of ECB) {
    const des = new Des(hex(key));
    assert.equal(toHex(des.encryptEcb(hex(plain))), cipher, `${key} / ${plain}`);
    assert.equal(toHex(des.decryptEcb(hex(cipher))), plain, `${key} / ${cipher} back`);
  }
});

test('DES-CBC: FIPS 81\'s example', () => {
  const des = new Des(hex('0123456789ABCDEF'));
  const iv = hex('1234567890ABCDEF');
  const plain = new TextEncoder().encode('Now is the time for all ');
  const cipher = des.encryptCbc(plain, iv);
  assert.equal(toHex(cipher), 'E5C7CDDE872BF27C43E934008C389C0F683788499A7C05F6');
  assert.deepEqual(des.decryptCbc(cipher, iv), plain);
  // ECB of the same three blocks: the first one agrees with CBC only through the IV.
  assert.equal(toHex(des.encryptEcb(plain)), '3FA40E8A984D48156A271787AB8883F9893D51EC4B563B53');
});

test('DES: a weak key is its own inverse (FIPS 74), and the parity bits are ignored', () => {
  const weak = new Des(hex('0101010101010101'));
  const x = hex('0123456789ABCDEF');
  assert.deepEqual(weak.encryptEcb(weak.encryptEcb(x)), x);
  // The low bit of each key byte is parity: flipping them all changes nothing.
  const a = new Des(hex('133457799BBCDFF1')).encryptEcb(x);
  const b = new Des(hex('123556789ABDDEF0')).encryptEcb(x);
  assert.deepEqual(a, b);
  assert.equal(toHex(a), '85E813540F0AB405');
});

test('PKCS #7: 1 to 8 bytes of their own count; the 500-byte header becomes 504 ending 04 04 04 04', () => {
  assert.deepEqual([...pkcs7(new Uint8Array(500)).subarray(496)], [0, 0, 0, 0, 4, 4, 4, 4]);
  assert.equal(pkcs7(new Uint8Array(500)).length, 504);
  assert.deepEqual([...pkcs7(new Uint8Array(8)).subarray(8)], [8, 8, 8, 8, 8, 8, 8, 8]);
  assert.deepEqual([...pkcs7(new Uint8Array(7)).subarray(7)], [1]);
});

test('DES-CBC agrees with OpenSSL\'s own, where its legacy provider can be turned on', (t) => {
  // Random keys, IVs and data, cross-checked in a child Node with OpenSSL's legacy provider (single DES lives
  // there since OpenSSL 3). Skipped where that provider isn't built in.
  const cases = Array.from({ length: 8 }, (_, i) => {
    const key = Uint8Array.from({ length: 8 }, (_, k) => (i * 37 + k * 101 + 7) & 255);
    const iv = Uint8Array.from({ length: 8 }, (_, k) => (i * 11 + k * 29 + 3) & 255);
    const data = Uint8Array.from({ length: 8 * (1 + i * 9) }, (_, k) => (k * 13 + i) & 255);
    return { key: toHex(key), iv: toHex(iv), data: toHex(data) };
  });
  const script = `
    const c = require('node:crypto');
    const out = JSON.parse(process.argv[1]).map((x) => {
      const e = c.createCipheriv('des-cbc', Buffer.from(x.key, 'hex'), Buffer.from(x.iv, 'hex'));
      e.setAutoPadding(false);
      return Buffer.concat([e.update(Buffer.from(x.data, 'hex')), e.final()]).toString('hex').toUpperCase();
    });
    process.stdout.write(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--openssl-legacy-provider', '-e', script, JSON.stringify(cases)], { encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) {
    t.skip(`no legacy provider here: ${(r.stderr || r.error?.message || '').split('\n')[0]}`);
    return;
  }
  const theirs = JSON.parse(r.stdout) as string[];
  cases.forEach((x, i) => assert.equal(toHex(new Des(hex(x.key)).encryptCbc(hex(x.data), hex(x.iv))), theirs[i]));
});
