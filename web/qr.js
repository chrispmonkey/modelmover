// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price

// A small QR Code maker with no dependencies, for the browser and for Node.
// It follows QR Code Model 2 as set out in ISO/IEC 18004: text goes in as UTF-8 bytes ("byte mode"
// only), at any of the four error correction levels (L, M, Q, H) and any size from version 1
// (21×21 modules) to version 40 (177×177). It picks the smallest version that fits, and of the
// eight masks it picks the one the standard's penalty rules score lowest, unless one is forced.
// The result is a grid of booleans that qrToSvg and qrToTerminal turn into something to show.

// How many error correction codewords each block gets, and how many blocks there are, for each
// version (index 1–40; index 0 unused) and level. Straight from the standard's tables.
const EC_PER_BLOCK = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
const BLOCKS = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};

// The two bits that name each level inside the format information.
const ECL_BITS = { L: 1, M: 0, Q: 3, H: 2 };

// ---------- Reed–Solomon error correction over GF(256), polynomial x^8+x^4+x^3+x^2+1 (0x11D) ----------

// Log and antilog tables make multiplying in the field a table lookup.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

// The generator polynomial (x - α^0)(x - α^1)…(x - α^(n-1)), highest power first, leading 1 dropped.
function generator(n) {
  let poly = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly.slice(1);
}

/** The `ecCount` error correction codewords for one block of data codewords. */
export function rsEncode(dataBytes, ecCount) {
  const gen = generator(ecCount);
  const rem = new Array(ecCount).fill(0);
  // Polynomial long division: what is left over is the error correction.
  for (const byte of dataBytes) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < ecCount; i++) rem[i] ^= gfMul(gen[i], factor);
  }
  return rem;
}

// ---------- Format and version information (BCH codes) ----------

// The remainder of `value << (degree of poly)` divided by `poly`, both read as binary polynomials.
function bchRemainder(value, poly) {
  const deg = 31 - Math.clz32(poly);
  let rem = value << deg;
  for (let bit = 31 - Math.clz32(rem); bit >= deg; bit--) {
    if (rem & (1 << bit)) rem ^= poly << (bit - deg);
  }
  return rem;
}

/** The 15 format bits for a level and mask, error-protected and XORed with 0x5412 as the standard says. */
export function formatBits(ecl, mask) {
  if (!(ecl in ECL_BITS)) throw new Error(`Unknown error correction level: ${ecl}`);
  const data = (ECL_BITS[ecl] << 3) | mask;
  return ((data << 10) | bchRemainder(data, 0x537)) ^ 0x5412;
}

/** The 18 version bits that versions 7 and up carry (6 bits of version, 12 of error protection). */
export function versionBits(version) {
  return (version << 12) | bchRemainder(version, 0x1f25);
}

// ---------- Sizes and layout ----------

// How many modules carry data (not finder, timing, alignment, format or version patterns).
function rawDataModules(version) {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}

function dataCodewords(version, ecl) {
  return Math.floor(rawDataModules(version) / 8) - EC_PER_BLOCK[ecl][version] * BLOCKS[ecl][version];
}

// The row/column centres of the alignment patterns: 6, then evenly spaced up to size - 7.
function alignmentPositions(version) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const out = [6];
  for (let pos = version * 4 + 10; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

// ---------- Building the symbol ----------

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// Holds the grid while it is drawn: `dark` is the picture, `fixed` marks function patterns.
function makeGrid(size) {
  const rows = () => Array.from({ length: size }, () => new Array(size).fill(false));
  return { size, dark: rows(), fixed: rows() };
}

function setFixed(g, r, c, isDark) {
  g.dark[r][c] = isDark;
  g.fixed[r][c] = true;
}

function drawFunctionPatterns(g, version) {
  const { size } = g;
  // Timing patterns: alternating along row 6 and column 6.
  for (let i = 0; i < size; i++) {
    setFixed(g, 6, i, i % 2 === 0);
    setFixed(g, i, 6, i % 2 === 0);
  }
  // Finder patterns (7×7 rings) with their light separators, in three corners.
  for (const [cr, cc] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
    for (let dr = -4; dr <= 4; dr++) {
      for (let dc = -4; dc <= 4; dc++) {
        const r = cr + dr;
        const c = cc + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const ring = Math.max(Math.abs(dr), Math.abs(dc));
        setFixed(g, r, c, ring !== 2 && ring !== 4);
      }
    }
  }
  // Alignment patterns (5×5 rings), everywhere on the grid except over the finders.
  const pos = alignmentPositions(version);
  const last = pos.length - 1;
  for (let i = 0; i <= last; i++) {
    for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFixed(g, pos[i] + dr, pos[j] + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }
  // Reserve the format areas now (real bits are written after masking) and the version blocks.
  drawFormat(g, 0);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((bits >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFixed(g, b, a, bit); // top right, 6 rows × 3 columns
      setFixed(g, a, b, bit); // bottom left, 3 rows × 6 columns
    }
  }
}

// Writes the 15 format bits twice (around the top-left finder, and split between the other two),
// plus the single always-dark module beside the bottom-left finder.
function drawFormat(g, bits) {
  const { size } = g;
  const bit = (i) => ((bits >> i) & 1) === 1;
  // First copy, bits 0–7 down column 8, then bits 8–14 leftwards along row 8 (skipping the timing line).
  for (let i = 0; i <= 5; i++) setFixed(g, i, 8, bit(i));
  setFixed(g, 7, 8, bit(6));
  setFixed(g, 8, 8, bit(7));
  setFixed(g, 8, 7, bit(8));
  for (let i = 9; i < 15; i++) setFixed(g, 8, 14 - i, bit(i));
  // Second copy: bits 0–7 along row 8 from the right edge, bits 8–14 up column 8 at the bottom.
  for (let i = 0; i < 8; i++) setFixed(g, 8, size - 1 - i, bit(i));
  for (let i = 8; i < 15; i++) setFixed(g, size - 15 + i, 8, bit(i));
  setFixed(g, size - 8, 8, true);
}

// Lays the codewords' bits into the free modules: two columns at a time from the right, snaking up
// then down, skipping the vertical timing column. Leftover modules (remainder bits) stay light.
function drawCodewords(g, codewords) {
  const { size } = g;
  let i = 0;
  const total = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++) {
      const r = upward ? size - 1 - v : v;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (g.fixed[r][c]) continue;
        if (i < total) g.dark[r][c] = ((codewords[i >> 3] >> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }
}

function applyMask(g, mask) {
  const test = MASKS[mask];
  for (let r = 0; r < g.size; r++) {
    for (let c = 0; c < g.size; c++) {
      if (!g.fixed[r][c] && test(r, c)) g.dark[r][c] = !g.dark[r][c];
    }
  }
}

// The standard's four penalty rules; lower is easier for a scanner.
function penalty(dark) {
  const size = dark.length;
  let score = 0;
  const at = (r, c) => dark[r][c];
  // Lines through the grid, as getters, so rows and columns share the same checks.
  const lines = [];
  for (let k = 0; k < size; k++) {
    lines.push((i) => at(k, i));
    lines.push((i) => at(i, k));
  }
  for (const get of lines) {
    // Rule 1: five or more of the same colour in a row scores 3, plus 1 for each extra.
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && get(i) === get(i - 1)) {
        run++;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    // Rule 3: dark-light-dark-dark-dark-light-dark with four light modules on either side scores 40
    // per side. Beyond the edge counts as light (the quiet zone).
    const cell = (i) => i >= 0 && i < size && get(i);
    for (let i = 0; i + 7 <= size; i++) {
      if (!(cell(i) && !cell(i + 1) && cell(i + 2) && cell(i + 3) && cell(i + 4) && !cell(i + 5) && cell(i + 6))) continue;
      const lightBefore = !cell(i - 1) && !cell(i - 2) && !cell(i - 3) && !cell(i - 4);
      const lightAfter = !cell(i + 7) && !cell(i + 8) && !cell(i + 9) && !cell(i + 10);
      if (lightBefore) score += 40;
      if (lightAfter) score += 40;
    }
  }
  // Rule 2: each 2×2 square of one colour scores 3.
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (at(r, c)) darkCount++;
      if (r + 1 < size && c + 1 < size) {
        const v = at(r, c);
        if (at(r, c + 1) === v && at(r + 1, c) === v && at(r + 1, c + 1) === v) score += 3;
      }
    }
  }
  // Rule 4: 10 for every full 5% the share of dark modules strays from 50%.
  const total = size * size;
  score += Math.floor(Math.abs(darkCount * 100 - total * 50) / (total * 5)) * 10;
  return score;
}

// Turns the bytes into data codewords: mode, length, the bytes, a terminator, then padding.
function dataCodewordsFor(bytes, version, capacity) {
  const bits = [];
  const put = (value, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const capBits = capacity * 8;
  put(0, Math.min(4, capBits - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    out.push(byte);
  }
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

// Splits data into blocks, adds error correction to each, and interleaves them as the standard says.
function interleave(data, version, ecl) {
  const blocks = BLOCKS[ecl][version];
  const ecLen = EC_PER_BLOCK[ecl][version];
  const raw = Math.floor(rawDataModules(version) / 8);
  const shortBlocks = blocks - (raw % blocks);
  const shortData = Math.floor(raw / blocks) - ecLen;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0, k = 0; b < blocks; b++) {
    const len = shortData + (b < shortBlocks ? 0 : 1);
    const chunk = data.slice(k, k + len);
    k += len;
    dataBlocks.push(chunk);
    ecBlocks.push(rsEncode(chunk, ecLen));
  }
  const out = [];
  for (let i = 0; i <= shortData; i++) {
    for (const chunk of dataBlocks) if (i < chunk.length) out.push(chunk[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return out;
}

/**
 * Encode text as a QR Code.
 * Returns { version, ecl, mask, size, modules }, where modules[row][col] is true for a dark module.
 */
export function encodeQr(text, { ecl = 'M', minVersion = 1, maxVersion = 40, mask = null } = {}) {
  if (!(ecl in ECL_BITS)) throw new Error(`Unknown error correction level: ${ecl} (use L, M, Q or H)`);
  if (!(Number.isInteger(minVersion) && Number.isInteger(maxVersion) && minVersion >= 1 && maxVersion <= 40 && minVersion <= maxVersion)) {
    throw new Error('QR versions must be whole numbers with 1 <= minVersion <= maxVersion <= 40');
  }
  if (mask !== null && !(Number.isInteger(mask) && mask >= 0 && mask <= 7)) {
    throw new Error('A QR mask must be a whole number from 0 to 7');
  }
  const bytes = new TextEncoder().encode(String(text));
  let version = minVersion;
  for (; version <= maxVersion; version++) {
    const needBits = 4 + (version <= 9 ? 8 : 16) + bytes.length * 8;
    if (needBits <= dataCodewords(version, ecl) * 8) break;
  }
  if (version > maxVersion) {
    throw new Error(
      `Text too long for a QR Code: ${bytes.length} bytes don't fit at level ${ecl} ` +
        `in version ${maxVersion} (${dataCodewords(maxVersion, ecl) - (maxVersion <= 9 ? 2 : 3)} bytes at most)`
    );
  }
  const size = version * 4 + 17;
  const g = makeGrid(size);
  drawFunctionPatterns(g, version);
  drawCodewords(g, interleave(dataCodewordsFor(bytes, version, dataCodewords(version, ecl)), version, ecl));

  // Try each mask (or just the forced one) and keep the lowest penalty; ties go to the lower number.
  let best = null;
  for (let m = 0; m < 8; m++) {
    if (mask !== null && m !== mask) continue;
    applyMask(g, m);
    drawFormat(g, formatBits(ecl, m));
    const score = mask !== null ? 0 : penalty(g.dark);
    if (!best || score < best.score) best = { mask: m, score, modules: g.dark.map((row) => row.slice()) };
    applyMask(g, m); // masking twice undoes it
  }
  return { version, ecl, mask: best.mask, size, modules: best.modules };
}

// ---------- Showing it ----------

const COLOUR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|var\(--[a-zA-Z0-9_-]+\))$/;

/** An SVG of the symbol: one path of dark modules on a light square, sized by CSS (no width/height). */
export function qrToSvg(qr, { border = 4, dark = '#000', light = '#fff' } = {}) {
  const fg = COLOUR.test(String(dark)) ? dark : '#000';
  const bg = COLOUR.test(String(light)) ? light : '#fff';
  const pad = Math.max(0, Math.floor(Number(border) || 0));
  const full = qr.size + pad * 2;
  let d = '';
  // One rectangle per horizontal run of dark modules keeps the path short.
  qr.modules.forEach((row, r) => {
    for (let c = 0; c < qr.size; c++) {
      if (!row[c]) continue;
      let end = c;
      while (end + 1 < qr.size && row[end + 1]) end++;
      d += `M${c + pad} ${r + pad}h${end - c + 1}v1h${-(end - c + 1)}z`;
      c = end;
    }
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges">` +
    `<rect width="${full}" height="${full}" fill="${bg}"/><path d="${d}" fill="${fg}"/></svg>`
  );
}

/**
 * The symbol as text for a terminal, two module rows per line using half blocks (▀ ▄ █ and space).
 * Scanners need dark-on-light, and terminals may have either background, so each line forces a
 * white background and black foreground with ANSI codes (\x1b[47m\x1b[30m … \x1b[0m): the block
 * characters draw the dark modules in black and the spaces show the white background.
 */
export function qrToTerminal(qr, { border = 2 } = {}) {
  const pad = Math.max(0, Math.floor(Number(border) || 0));
  const full = qr.size + pad * 2;
  const isDark = (r, c) => {
    r -= pad;
    c -= pad;
    return r >= 0 && r < qr.size && c >= 0 && c < qr.size && qr.modules[r][c];
  };
  const lines = [];
  for (let r = 0; r < full; r += 2) {
    let line = '';
    for (let c = 0; c < full; c++) {
      const top = isDark(r, c);
      const bottom = r + 1 < full && isDark(r + 1, c);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(`\x1b[47m\x1b[30m${line}\x1b[0m`);
  }
  return lines.join('\n') + '\n';
}
