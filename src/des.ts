/**
 * Single DES (FIPS PUB 46-3) and its CBC mode (FIPS PUB 81), in plain
 * TypeScript. The Turing USB panels want every command header encrypted
 * with DES-CBC, and Node 17 and later ship OpenSSL 3, which only offers
 * single DES in its "legacy" provider, off by default.
 *
 * Written from the standard's tables, bit by bit and for clarity rather than
 * speed: a command is 504 bytes (63 blocks), a fraction of a millisecond.
 * Bits are numbered as in FIPS 46-3: 1 is the most significant bit of the
 * first byte. DES is long broken as a cipher; here it is only what the
 * panel expects, with a key everyone knows.
 */

/* ---------- the tables of FIPS 46-3 ---------- */

/** Initial permutation IP. */
const IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

/** Its inverse, IP⁻¹ (the final permutation). */
const FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

/** E: the 32-bit half expanded to 48 bits. */
const E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9,
  8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17,
  16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25,
  24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

/** P: the permutation after the S-boxes. */
const P = [16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25];

/** Permuted choice 1: 56 key bits (the parity bits 8, 16… 64 left out), C then D. */
const PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];

/** Permuted choice 2: the 48 bits of each round's key, from C and D. */
const PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10,
  23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
  41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
  44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

/** Left shifts of C and D before each of the 16 rounds. */
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

/** The eight S-boxes, each 4 rows of 16: row from bits 1 and 6 of the 6-bit group, column from bits 2 to 5. */
const S = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
    0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
    4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
    15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
    3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
    0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
    13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
    13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
    13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
    1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
    13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
    10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
    3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
    14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
    4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
    11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
    10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
    9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
    4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
    13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
    1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
    6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
    1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
    7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
    2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

/* ---------- bits ---------- */

/** The bits of `bytes` (8 of them), most significant first: bit 1 of the standard is index 0. */
function toBits(bytes: Uint8Array, offset: number): Uint8Array {
  const out = new Uint8Array(64);
  for (let i = 0; i < 64; i++) out[i] = (bytes[offset + (i >> 3)]! >> (7 - (i & 7))) & 1;
  return out;
}

function fromBits(bits: Uint8Array, out: Uint8Array, offset: number): void {
  for (let b = 0; b < 8; b++) {
    let v = 0;
    for (let i = 0; i < 8; i++) v = (v << 1) | bits[b * 8 + i]!;
    out[offset + b] = v;
  }
}

/** `table` applied to `bits`: output bit k is input bit table[k] (numbered from 1). */
function permute(bits: Uint8Array, table: readonly number[]): Uint8Array {
  const out = new Uint8Array(table.length);
  for (let k = 0; k < table.length; k++) out[k] = bits[table[k]! - 1]!;
  return out;
}

/* ---------- the key schedule ---------- */

/** The 16 round keys of a key, 48 bits each. */
export function roundKeys(key: Uint8Array): Uint8Array[] {
  if (key.length !== 8) throw new Error(`a DES key is 8 bytes, not ${key.length}`);
  const cd = permute(toBits(key, 0), PC1);
  let c: Uint8Array = cd.slice(0, 28);
  let d: Uint8Array = cd.slice(28, 56);
  const keys: Uint8Array[] = [];
  for (const shift of SHIFTS) {
    c = rotate(c, shift);
    d = rotate(d, shift);
    const joined = new Uint8Array(56);
    joined.set(c, 0);
    joined.set(d, 28);
    keys.push(permute(joined, PC2));
  }
  return keys;
}

const rotate = (bits: Uint8Array, n: number): Uint8Array => {
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = bits[(i + n) % bits.length]!;
  return out;
};

/* ---------- one block ---------- */

/** The cipher function f(R, K): expansion, the round key, the S-boxes, then P. */
function f(r: Uint8Array, k: Uint8Array): Uint8Array {
  const x = permute(r, E);
  for (let i = 0; i < 48; i++) x[i]! ^= k[i]!;
  const s = new Uint8Array(32);
  for (let box = 0; box < 8; box++) {
    const b = box * 6;
    const row = (x[b]! << 1) | x[b + 5]!;
    const col = (x[b + 1]! << 3) | (x[b + 2]! << 2) | (x[b + 3]! << 1) | x[b + 4]!;
    const v = S[box]![row * 16 + col]!;
    for (let i = 0; i < 4; i++) s[box * 4 + i] = (v >> (3 - i)) & 1;
  }
  return permute(s, P);
}

/** One 8-byte block, enciphered with `keys` in order (or deciphered, with them reversed). */
function block(input: Uint8Array, inOffset: number, keys: readonly Uint8Array[], out: Uint8Array, outOffset: number): void {
  const lr = permute(toBits(input, inOffset), IP);
  let l = lr.slice(0, 32);
  let r = lr.slice(32, 64);
  for (const k of keys) {
    const fr = f(r, k);
    const next = new Uint8Array(32);
    for (let i = 0; i < 32; i++) next[i] = l[i]! ^ fr[i]!;
    l = r;
    r = next;
  }
  // The preoutput is R16 L16: the halves swapped after the last round.
  const rl = new Uint8Array(64);
  rl.set(r, 0);
  rl.set(l, 32);
  fromBits(permute(rl, FP), out, outOffset);
}

/** A key, scheduled once. */
export class Des {
  private readonly enc: Uint8Array[];
  private readonly dec: Uint8Array[];

  constructor(key: Uint8Array) {
    this.enc = roundKeys(key);
    this.dec = [...this.enc].reverse();
  }

  /** ECB, one or more whole blocks: for the test vectors. */
  encryptEcb(data: Uint8Array): Uint8Array {
    return this.ecb(data, this.enc);
  }

  decryptEcb(data: Uint8Array): Uint8Array {
    return this.ecb(data, this.dec);
  }

  private ecb(data: Uint8Array, keys: Uint8Array[]): Uint8Array {
    whole(data);
    const out = new Uint8Array(data.length);
    for (let o = 0; o < data.length; o += 8) block(data, o, keys, out, o);
    return out;
  }

  /** CBC (FIPS 81): each block XORed with the ciphertext before it (the IV for the first), then enciphered. No padding: whole blocks only. */
  encryptCbc(data: Uint8Array, iv: Uint8Array): Uint8Array {
    whole(data);
    if (iv.length !== 8) throw new Error('a DES IV is 8 bytes');
    const out = new Uint8Array(data.length);
    const x = new Uint8Array(8);
    let prev: Uint8Array = iv;
    let prevOffset = 0;
    for (let o = 0; o < data.length; o += 8) {
      for (let i = 0; i < 8; i++) x[i] = data[o + i]! ^ prev[prevOffset + i]!;
      block(x, 0, this.enc, out, o);
      prev = out;
      prevOffset = o;
    }
    return out;
  }

  decryptCbc(data: Uint8Array, iv: Uint8Array): Uint8Array {
    whole(data);
    if (iv.length !== 8) throw new Error('a DES IV is 8 bytes');
    const out = new Uint8Array(data.length);
    for (let o = 0; o < data.length; o += 8) {
      block(data, o, this.dec, out, o);
      for (let i = 0; i < 8; i++) out[o + i]! ^= o === 0 ? iv[i]! : data[o - 8 + i]!;
    }
    return out;
  }
}

function whole(data: Uint8Array): void {
  if (data.length % 8 !== 0) throw new Error(`DES works on whole 8-byte blocks: ${data.length} bytes`);
}

/** PKCS #7 padding to whole 8-byte blocks: n bytes of value n, 1 to 8 of them. */
export function pkcs7(data: Uint8Array): Uint8Array {
  const n = 8 - (data.length % 8);
  const out = new Uint8Array(data.length + n);
  out.set(data, 0);
  out.fill(n, data.length);
  return out;
}
