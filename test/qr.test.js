// The QR Code maker in web/qr.js: known vectors from ISO/IEC 18004 and the thonky.com tutorial,
// the layout of the symbol, version choice, and round trips through a small decoder written here
// from the standard, apart from the encoder's own tables, so the two have to agree to pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQr, qrToSvg, qrToTerminal, rsEncode, formatBits, versionBits } from '../web/qr.js';

// A realistic pairing link: two hosts, a port, two 32-byte and one 16-byte base64url values.
const PAIR_URI =
  'modelmover://pair?v=1&h=192.168.1.20&h=10.0.0.5&p=47470' +
  '&fp=PVK921CRj0TvAaSXN6IupuuGc1A6YP6gRErmTOCkymE' +
  '&c=1g_gKp1LQnKN7fP4MTDdn7XBkWkzmnIBvCU14Nk4RtM' +
  '&o=mfgdNKJGDJVxJT0dBUF0tQ' +
  '&e=1766300000';

// ---------------------------------------------------------------------------------------------
// A minimal byte-mode decoder, written from the standard without using the encoder's internals.
// ---------------------------------------------------------------------------------------------

// Alignment pattern centres per version (ISO/IEC 18004 Annex E), as written in the standard.
const ALIGN = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62],
  [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
  [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106], [6, 32, 58, 84, 110], [6, 30, 58, 86, 114], [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122], [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134], [6, 34, 60, 86, 112, 138], [6, 30, 58, 86, 114, 142], [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154], [6, 28, 54, 80, 106, 132, 158], [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170],
];

// Error correction per version: "codewords per block/number of blocks" for L, M, Q and H
// (ISO/IEC 18004 Table 9). The total codeword count is not tabled here: the decoder counts it.
const EC_TABLE = `
1: 7/1 10/1 13/1 17/1
2: 10/1 16/1 22/1 28/1
3: 15/1 26/1 18/2 22/2
4: 20/1 18/2 26/2 16/4
5: 26/1 24/2 18/4 22/4
6: 18/2 16/4 24/4 28/4
7: 20/2 18/4 18/6 26/5
8: 24/2 22/4 22/6 26/6
9: 30/2 22/5 20/8 24/8
10: 18/4 26/5 24/8 28/8
11: 20/4 30/5 28/8 24/11
12: 24/4 22/8 26/10 28/11
13: 26/4 22/9 24/12 22/16
14: 30/4 24/9 20/16 24/16
15: 22/6 24/10 30/12 24/18
16: 24/6 28/10 24/17 30/16
17: 28/6 28/11 28/16 28/19
18: 30/6 26/13 28/18 28/21
19: 28/7 26/14 26/21 26/25
20: 28/8 26/16 30/20 28/25
21: 28/8 26/17 28/23 30/25
22: 28/9 28/17 30/23 24/34
23: 30/9 28/18 30/25 30/30
24: 30/10 28/20 30/27 30/32
25: 26/12 28/21 30/29 30/35
26: 28/12 28/23 28/34 30/37
27: 30/12 28/25 30/34 30/40
28: 30/13 28/26 30/35 30/42
29: 30/14 28/28 30/38 30/45
30: 30/15 28/29 30/40 30/48
31: 30/16 28/31 30/43 30/51
32: 30/17 28/33 30/45 30/54
33: 30/18 28/35 30/48 30/57
34: 30/19 28/37 30/51 30/60
35: 30/19 28/38 30/53 30/63
36: 30/20 28/40 30/56 30/66
37: 30/21 28/43 30/59 30/70
38: 30/22 28/45 30/62 30/74
39: 30/24 28/47 30/65 30/77
40: 30/25 28/49 30/68 30/81
`;
const LEVELS = ['L', 'M', 'Q', 'H'];
const EC = {};
for (const line of EC_TABLE.trim().split('\n')) {
  const [v, rest] = line.split(':');
  EC[Number(v)] = Object.fromEntries(
    rest.trim().split(' ').map((pair, i) => {
      const [perBlock, blocks] = pair.split('/').map(Number);
      return [LEVELS[i], { perBlock, blocks }];
    })
  );
}

// GF(256) arithmetic for checking each block's error correction (generator polynomial 0x11D).
const GF_EXP = [];
const GF_LOG = [];
for (let i = 0, x = 1; i < 255; i++) {
  GF_EXP[i] = x;
  GF_LOG[x] = i;
  x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : x << 1;
}
const gfMultiply = (a, b) => (a && b ? GF_EXP[(GF_LOG[a] + GF_LOG[b]) % 255] : 0);

// A clean codeword has every syndrome zero: the block, read as a polynomial, vanishes at α^0…α^(n-1).
function syndromesAreZero(block, ecCount) {
  for (let i = 0; i < ecCount; i++) {
    let value = 0;
    for (const byte of block) value = gfMultiply(value, GF_EXP[i]) ^ byte;
    if (value !== 0) return false;
  }
  return true;
}

// The BCH check bits: polynomial remainder of `data` shifted left by the generator's degree.
function bchCheck(data, generatorPoly, degree) {
  let value = data << degree;
  for (let bit = 30; bit >= degree; bit--) {
    if (value & (1 << bit)) value ^= generatorPoly << (bit - degree);
  }
  return value;
}

// Mask conditions as the standard writes them, with i = row and j = column.
const MASK_RULES = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
];

// The 15 format bits as read from each copy, bit 14 first.
function readFormatCopies(m) {
  const n = m.length;
  const bit = (r, c) => (m[r][c] ? 1 : 0);
  let first = 0;
  // Copy 1 wraps the top-left finder: along row 8 from the left (skipping column 6), then up column 8.
  for (const c of [0, 1, 2, 3, 4, 5, 7, 8]) first = (first << 1) | bit(8, c);
  for (const r of [7, 5, 4, 3, 2, 1, 0]) first = (first << 1) | bit(r, 8);
  let second = 0;
  // Copy 2: up column 8 at the bottom-left (7 bits), then along row 8 at the top-right (8 bits).
  for (let r = n - 1; r >= n - 7; r--) second = (second << 1) | bit(r, 8);
  for (let c = n - 8; c < n; c++) second = (second << 1) | bit(8, c);
  return [first, second];
}

// The 18 version bits as read from each copy (bit 17 first), for versions 7 and up.
function readVersionCopies(m) {
  const n = m.length;
  let topRight = 0;
  let bottomLeft = 0;
  for (let i = 17; i >= 0; i--) {
    const a = Math.floor(i / 3);
    const b = n - 11 + (i % 3);
    topRight = (topRight << 1) | (m[a][b] ? 1 : 0);
    bottomLeft = (bottomLeft << 1) | (m[b][a] ? 1 : 0);
  }
  return [topRight, bottomLeft];
}

// Which modules belong to function patterns (and so carry no data).
function functionMap(version) {
  const n = version * 4 + 17;
  const fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const fill = (r0, r1, c0, c1) => {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn[r][c] = true;
  };
  fill(0, 8, 0, 8); // top-left finder, separator and format info
  fill(0, 8, n - 8, n - 1); // top-right finder, separator and format info
  fill(n - 8, n - 1, 0, 8); // bottom-left finder, separator, format info and the dark module
  fill(6, 6, 0, n - 1); // timing row
  fill(0, n - 1, 6, 6); // timing column
  const centres = ALIGN[version];
  for (const r of centres) {
    for (const c of centres) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
      fill(r - 2, r + 2, c - 2, c + 2);
    }
  }
  if (version >= 7) {
    fill(0, 5, n - 11, n - 9);
    fill(n - 11, n - 9, 0, 5);
  }
  return fn;
}

/** Decode a clean byte-mode symbol: { text, version, ecl, mask }. Throws on anything unexpected. */
function decodeQr(modules) {
  const n = modules.length;
  const version = (n - 17) / 4;
  assert.ok(Number.isInteger(version) && version >= 1 && version <= 40, `odd size ${n}`);

  // Format information: both copies must agree and carry valid check bits.
  const [f1, f2] = readFormatCopies(modules);
  assert.equal(f1, f2, 'the two format copies differ');
  const format = f1 ^ 0x5412;
  const formatData = format >> 10;
  assert.equal(format & 0x3ff, bchCheck(formatData, 0x537, 10), 'format check bits are wrong');
  const ecl = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' }[formatData >> 3];
  const mask = formatData & 7;

  if (version >= 7) {
    const [v1, v2] = readVersionCopies(modules);
    assert.equal(v1, v2, 'the two version copies differ');
    assert.equal(v1 >> 12, version, 'version info disagrees with the size');
    assert.equal(v1 & 0xfff, bchCheck(version, 0x1f25, 12), 'version check bits are wrong');
  }

  // Read the data modules in the zigzag order, unmasking as we go.
  const fn = functionMap(version);
  const bits = [];
  let upward = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col = 5; // the vertical timing column is skipped as a whole
    for (let k = 0; k < n; k++) {
      const row = upward ? n - 1 - k : k;
      for (const c of [col, col - 1]) {
        if (fn[row][c]) continue;
        bits.push((modules[row][c] ? 1 : 0) ^ (MASK_RULES[mask](row, c) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  const total = Math.floor(bits.length / 8);
  const codewords = [];
  for (let i = 0; i < total; i++) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i * 8 + j];
    codewords.push(byte);
  }

  // Undo the interleaving: data codewords round-robin across blocks (longer blocks last), then EC.
  const { perBlock, blocks } = EC[version][ecl];
  const longBlocks = total % blocks;
  const shortLen = Math.floor(total / blocks) - perBlock;
  const lens = Array.from({ length: blocks }, (_, b) => shortLen + (b >= blocks - longBlocks ? 1 : 0));
  const data = lens.map(() => []);
  const ecc = lens.map(() => []);
  let k = 0;
  for (let i = 0; i <= shortLen; i++) {
    for (let b = 0; b < blocks; b++) if (i < lens[b]) data[b].push(codewords[k++]);
  }
  for (let i = 0; i < perBlock; i++) {
    for (let b = 0; b < blocks; b++) ecc[b].push(codewords[k++]);
  }
  assert.equal(k, total, 'codeword count does not match the block structure');
  for (let b = 0; b < blocks; b++) {
    assert.ok(syndromesAreZero([...data[b], ...ecc[b]], perBlock), `block ${b} fails its error check`);
  }

  // Parse the one byte-mode segment.
  const stream = data.flat();
  let pos = 0;
  const take = (len) => {
    let v = 0;
    for (let i = 0; i < len; i++, pos++) v = (v << 1) | ((stream[pos >> 3] >> (7 - (pos & 7))) & 1);
    return v;
  };
  assert.equal(take(4), 0b0100, 'expected a byte-mode segment');
  const count = take(version <= 9 ? 8 : 16);
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) bytes[i] = take(8);
  if (pos + 4 <= stream.length * 8) assert.equal(take(4), 0, 'expected the terminator');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return { text, version, ecl, mask };
}

// ---------------------------------------------------------------------------------------------
// Known vectors
// ---------------------------------------------------------------------------------------------

test('Reed–Solomon matches the "HELLO WORLD" 1-M example', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsEncode(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('format information matches the standard table', () => {
  assert.equal(formatBits('L', 4), 0b110011000101111);
  assert.equal(formatBits('M', 0), 0b101010000010010);
  assert.equal(formatBits('Q', 0), 0b011010101011111);
  assert.equal(formatBits('H', 0), 0b001011010001001);
  // Every level/mask pair gives a distinct code.
  const all = new Set();
  for (const l of LEVELS) for (let m = 0; m < 8; m++) all.add(formatBits(l, m));
  assert.equal(all.size, 32);
});

test('version information matches the standard table', () => {
  assert.equal(versionBits(7), 0b000111110010010100);
  assert.equal(versionBits(40), 0b101000110001101001);
  for (let v = 7; v <= 40; v++) assert.equal(versionBits(v) >> 12, v);
});

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

function assertFinder(m, top, left) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      assert.equal(m[top + r][left + c], ring !== 2, `finder at ${top},${left} wrong at ${r},${c}`);
    }
  }
}

test('every version has the right size, finders, timing lines and dark module', () => {
  for (let v = 1; v <= 40; v++) {
    const qr = encodeQr('a', { minVersion: v, ecl: 'L', mask: v % 8 });
    const n = 17 + 4 * v;
    assert.equal(qr.version, v);
    assert.equal(qr.size, n);
    assert.equal(qr.modules.length, n);
    for (const row of qr.modules) assert.equal(row.length, n);
    assertFinder(qr.modules, 0, 0);
    assertFinder(qr.modules, 0, n - 7);
    assertFinder(qr.modules, n - 7, 0);
    // Separators: the light line around each finder.
    for (let i = 0; i < 8; i++) {
      assert.equal(qr.modules[7][i], false);
      assert.equal(qr.modules[i][7], false);
      assert.equal(qr.modules[7][n - 1 - i], false);
      assert.equal(qr.modules[n - 8][i], false);
    }
    for (let i = 8; i < n - 8; i++) {
      assert.equal(qr.modules[6][i], i % 2 === 0, `timing row, version ${v}`);
      assert.equal(qr.modules[i][6], i % 2 === 0, `timing column, version ${v}`);
    }
    assert.equal(qr.modules[4 * v + 9][8], true, `dark module, version ${v}`);
  }
});

test('alignment patterns sit where the standard puts them', () => {
  for (const v of [2, 7, 14, 21, 32, 40]) {
    const { modules: m } = encodeQr('x', { minVersion: v, ecl: 'M', mask: 0 });
    const n = m.length;
    const centres = ALIGN[v];
    for (const r of centres) {
      for (const c of centres) {
        if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            assert.equal(m[r + dr][c + dc], Math.max(Math.abs(dr), Math.abs(dc)) !== 1, `v${v} alignment at ${r},${c}`);
          }
        }
      }
    }
  }
});

test('both format copies read back as formatBits(ecl, mask), for every level and forced mask', () => {
  for (const ecl of LEVELS) {
    for (let mask = 0; mask < 8; mask++) {
      const qr = encodeQr('format check', { ecl, mask });
      assert.equal(qr.mask, mask);
      assert.equal(qr.ecl, ecl);
      const [first, second] = readFormatCopies(qr.modules);
      assert.equal(first, formatBits(ecl, mask));
      assert.equal(second, formatBits(ecl, mask));
    }
  }
});

test('versions 7 and up carry both copies of the version information', () => {
  for (const v of [7, 8, 20, 40]) {
    const qr = encodeQr('v', { minVersion: v });
    assert.deepEqual(readVersionCopies(qr.modules), [versionBits(v), versionBits(v)]);
  }
});

// ---------------------------------------------------------------------------------------------
// Choosing a version
// ---------------------------------------------------------------------------------------------

// Byte-mode capacities from the standard's Table 7: [version, L, M, Q, H].
const CAPACITY = [
  [1, 17, 14, 11, 7],
  [2, 32, 26, 20, 14],
  [3, 53, 42, 32, 24],
  [4, 78, 62, 46, 34],
  [5, 106, 84, 60, 44],
  [7, 154, 122, 86, 64],
  [10, 271, 213, 151, 119],
  [40, 2953, 2331, 1663, 1273],
];

test('the smallest version that fits is chosen, at the standard capacities', () => {
  for (const [v, ...caps] of CAPACITY) {
    LEVELS.forEach((ecl, i) => {
      assert.equal(encodeQr('z'.repeat(caps[i]), { ecl }).version, v, `${caps[i]} bytes at ${ecl}`);
      if (v < 40) assert.ok(encodeQr('z'.repeat(caps[i] + 1), { ecl }).version > v, `${caps[i] + 1} bytes at ${ecl}`);
    });
  }
  // Capacity counts UTF-8 bytes, not characters: "é" is two bytes, so 7 fill 1-M's 14 and 8 do not.
  assert.equal(encodeQr('é'.repeat(7), { ecl: 'M' }).version, 1);
  assert.equal(encodeQr('é'.repeat(8), { ecl: 'M' }).version, 2);
  assert.equal(encodeQr('', {}).version, 1);
});

test('too much text throws a clear error', () => {
  assert.equal(encodeQr('y'.repeat(1273), { ecl: 'H' }).version, 40);
  assert.throws(() => encodeQr('y'.repeat(1274), { ecl: 'H' }), /too long.*1274 bytes.*level H.*version 40/i);
  assert.throws(() => encodeQr('y'.repeat(15), { ecl: 'M', maxVersion: 1 }), /too long/i);
  assert.throws(() => encodeQr('x', { ecl: 'X' }), /error correction level/);
  assert.throws(() => encodeQr('x', { mask: 8 }), /mask/);
  assert.throws(() => encodeQr('x', { minVersion: 5, maxVersion: 4 }), /versions/);
});

test('minVersion raises the version; output is deterministic; the default level is M', () => {
  assert.equal(encodeQr('hi', { minVersion: 9 }).version, 9);
  const a = encodeQr(PAIR_URI, { ecl: 'Q' });
  const b = encodeQr(PAIR_URI, { ecl: 'Q' });
  assert.deepEqual(a, b);
  assert.equal(encodeQr('hi').ecl, 'M');
  assert.ok(a.mask >= 0 && a.mask <= 7);
});

// ---------------------------------------------------------------------------------------------
// Round trips through the decoder above
// ---------------------------------------------------------------------------------------------

test('round trips at every level and across versions, including multi-block and version-info symbols', () => {
  const samples = ['', 'Hi', 'Café ✓', 'https://example.com/', PAIR_URI, 'Z'.repeat(1000)];
  const versions = [1, 2, 5, 7, 10, 25, 40];
  const covered = new Set();
  for (const text of samples) {
    for (const ecl of LEVELS) {
      for (const v of versions) {
        let qr;
        try {
          qr = encodeQr(text, { ecl, minVersion: v, maxVersion: v });
        } catch {
          continue; // does not fit this version at this level
        }
        const out = decodeQr(qr.modules);
        assert.deepEqual(out, { text, version: v, ecl, mask: qr.mask }, `${JSON.stringify(text.slice(0, 20))} at ${v}-${ecl}`);
        covered.add(`${v}-${ecl}`);
      }
    }
  }
  // Every version × level combination listed was exercised by at least one string.
  for (const v of versions) for (const ecl of LEVELS) assert.ok(covered.has(`${v}-${ecl}`), `${v}-${ecl} untested`);
  // The pairing link itself, at the levels a phone camera would likely see.
  for (const ecl of LEVELS) assert.equal(decodeQr(encodeQr(PAIR_URI, { ecl }).modules).text, PAIR_URI);
});

test('round trips at all 40 versions, all levels and all masks', () => {
  for (let v = 1; v <= 40; v++) {
    for (const ecl of LEVELS) {
      const mask = (v + LEVELS.indexOf(ecl)) % 8;
      const text = `${v}${ecl}${'✓.'.repeat(v - 1)}`;
      const out = decodeQr(encodeQr(text, { ecl, minVersion: v, maxVersion: v, mask }).modules);
      assert.deepEqual(out, { text, version: v, ecl, mask });
    }
  }
});

test('the full data capacity round trips at the largest symbol', () => {
  const text = Array.from({ length: 2953 }, (_, i) => String.fromCharCode(33 + (i % 90))).join('');
  const qr = encodeQr(text, { ecl: 'L' });
  assert.equal(qr.version, 40);
  assert.equal(decodeQr(qr.modules).text, text);
});

// ---------------------------------------------------------------------------------------------
// Fixed symbols, checked against an independent decoder
// ---------------------------------------------------------------------------------------------

// These matrices were rendered to PNG and decoded to the exact input by Apple's CoreImage QR
// detector (CIDetectorTypeQRCode) on 2026-12-21. Each row is hex, padded with zero bits at the end.
const FIXTURES = [
  {
    text: 'https://ex.com',
    options: { ecl: 'M', mask: 2 },
    version: 1,
    rows: [
      'fe0bf8',
      '826a08',
      'bab2e8',
      'baf2e8',
      'ba8ae8',
      '82aa08',
      'feabf8',
      '00b800',
      'be73e0',
      'b047f8',
      'b27f30',
      '1c74e0',
      'f7b2c8',
      '00a5e8',
      'fe3d30',
      '8295e8',
      'baefd8',
      'bac2a0',
      'baf920',
      '8240e0',
      'fed350',
    ],
  },
  {
    text: PAIR_URI,
    options: { ecl: 'Q', minVersion: 7, mask: 2 },
    version: 12,
    rows: [
      'fe84ebf2d5b04d3f8',
      '82689a57aa67aca08',
      'ba55b5b32cb902ae8',
      'ba50f325a327a32e8',
      'baef97efe5f15cae8',
      '82a7948e370626208',
      'feaaaaaaaaaaaabf8',
      '002514aa2d437c000',
      '7f46e773ea96e7988',
      '19eeba646daa9a4c0',
      'ce65a83838dcf4cc0',
      '1d09255f76e61c340',
      '8ff443c5075791ae8',
      '915a2d8f0dac420a8',
      '1e5288f5385fe4fd0',
      '41bb89bfdd2f1f940',
      '16aa66be9655d3ea8',
      'a1c6a2b35cf49e148',
      '8ec3c5d59267d3610',
      '15de17e781394bad8',
      '7f0f994be614a0f80',
      '7971b2c5adf5cf4c8',
      '8a430e5af4132f398',
      'b0b960cf94d175650',
      '0ecbc0464116a9290',
      '481ccec325f01c5a8',
      'c7a50fe860a5eb390',
      'e8b5f0e751194c150',
      '5bbe47859662b2190',
      'b8c80061d1605f188',
      'dffb0573f630e0f80',
      '08bb450e388dba898',
      'ea98aababd40a7ae0',
      '08b813a621f19a8a8',
      'bf82de0ffca4e5fb0',
      'a54bd1fff9fe33dc0',
      'a65875f1c656c20b0',
      '29b1f1498db9d37e8',
      '57d2cbc46a5ed8050',
      '88d4c018c5c043f90',
      '6e90e17f231be6070',
      'f944a22edd49cec88',
      'b7e6dc16dd3f028c0',
      '0dd52f068cb82b688',
      '322147a4b461f6878',
      'b1ba4705407547488',
      '86152830cf9bd2180',
      'a95480dfe225638c0',
      '47b1ef879b11c6c58',
      '207cfae914254fd88',
      '238d687d4d5030990',
      '3d6fb80638ab4f750',
      'd6162f9dc13294b70',
      '6ca1eba141b4de6e8',
      '368d0b1e5e1ecf2d0',
      '91b71aea5713ed4d0',
      '6b1ef063ea37b6f98',
      '00acd7723fe4e28e8',
      'feb71ccaa9ba98ac0',
      '82cdfcd220c15e8c8',
      'bac393e3f872c6fc8',
      'baa364ce0decc79f0',
      'ba823bf1a762ea5b0',
      '8287ba36c30d02050',
      'fe4e7cc2b650d6e20',
    ],
  },
];

function rowsToHex(modules) {
  return modules.map((row) => {
    const bits = row.map((b) => (b ? '1' : '0')).join('');
    const padded = bits.padEnd(Math.ceil(bits.length / 4) * 4, '0');
    let hex = '';
    for (let i = 0; i < padded.length; i += 4) hex += parseInt(padded.slice(i, i + 4), 2).toString(16);
    return hex;
  });
}

test('the encoder reproduces symbols checked against Apple CoreImage', () => {
  for (const f of FIXTURES) {
    const qr = encodeQr(f.text, f.options);
    assert.equal(qr.version, f.version);
    assert.deepEqual(rowsToHex(qr.modules), f.rows);
    assert.equal(decodeQr(qr.modules).text, f.text);
  }
});

test('the automatic mask choice is one of the masks and is stable for the fixtures', () => {
  // The fixtures were made with the automatically chosen mask, then pinned.
  for (const f of FIXTURES) {
    const { mask, ...rest } = f.options;
    assert.equal(encodeQr(f.text, rest).mask, mask);
  }
});

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

test('qrToSvg draws exactly the dark modules, sized by viewBox only', () => {
  const qr = encodeQr('svg test', { ecl: 'L' });
  const svg = qrToSvg(qr);
  const full = qr.size + 8;
  assert.match(svg, new RegExp(`^<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges">`));
  assert.doesNotMatch(svg.match(/<svg[^>]*>/)[0], /\swidth=|\sheight=/);
  assert.equal((svg.match(/<path /g) || []).length, 1);
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#fff"\/>/);
  // Paint the path's runs back onto a grid and compare with the modules.
  const grid = Array.from({ length: qr.size }, () => new Array(qr.size).fill(false));
  const d = svg.match(/ d="([^"]*)"/)[1];
  for (const [, x, y, w] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let i = 0; i < Number(w); i++) grid[Number(y) - 4][Number(x) - 4 + i] = true;
  }
  assert.deepEqual(grid, qr.modules);
});

test('qrToSvg accepts simple colours and border, and refuses anything else', () => {
  const qr = encodeQr('c');
  assert.match(qrToSvg(qr, { dark: 'var(--ink)', light: '#fafafa' }), /fill="#fafafa".*fill="var\(--ink\)"/);
  assert.match(qrToSvg(qr, { dark: 'navy', light: 'white' }), /fill="white".*fill="navy"/);
  const bad = qrToSvg(qr, { dark: '"/><script>alert(1)</script>', light: 'url(#x)' });
  assert.doesNotMatch(bad, /script|url\(/);
  assert.match(bad, /fill="#fff".*fill="#000"/);
  assert.match(qrToSvg(qr, { border: 0 }), /viewBox="0 0 21 21"/);
});

test('qrToTerminal uses half blocks on a forced white background and maps back to the modules', () => {
  const qr = encodeQr('terminal', { ecl: 'M' });
  const border = 2;
  const out = qrToTerminal(qr, { border });
  const lines = out.trimEnd().split('\n');
  const full = qr.size + border * 2;
  assert.equal(lines.length, Math.ceil(full / 2));
  const grid = Array.from({ length: full + 1 }, () => new Array(full).fill(false));
  lines.forEach((line, i) => {
    assert.ok(line.startsWith('\x1b[47m\x1b[30m') && line.endsWith('\x1b[0m'));
    const body = [...line.slice(10, -4)];
    assert.equal(body.length, full);
    body.forEach((ch, c) => {
      assert.ok(' ▀▄█'.includes(ch), `unexpected character ${ch}`);
      grid[i * 2][c] = ch === '▀' || ch === '█';
      grid[i * 2 + 1][c] = ch === '▄' || ch === '█';
    });
  });
  for (let r = 0; r < full; r++) {
    for (let c = 0; c < full; c++) {
      const inside = r >= border && c >= border && r < border + qr.size && c < border + qr.size;
      assert.equal(grid[r][c], inside && qr.modules[r - border][c - border], `terminal module ${r},${c}`);
    }
  }
});
