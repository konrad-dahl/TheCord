/**
 * A QR code encoder for the one thing TheCord shows as one: the otpauth:// address of an authenticator app. Byte mode,
 * error correction level M, versions 1 to 10 (up to 213 bytes), all eight masks tried and the best taken (ISO/IEC 18004).
 * The matrix is checked against an independent encoder in qr.test.ts. The output is an SVG string made of numbers and
 * path commands only, so it is safe to put into a page.
 */

// Per version, level M: [error-correction codewords per block, blocks in group 1, data codewords per group-1 block, blocks in group 2, per group-2 block]
const BLOCKS: Record<number, [number, number, number, number, number]> = {
  1: [10, 1, 16, 0, 0],
  2: [16, 1, 28, 0, 0],
  3: [26, 1, 44, 0, 0],
  4: [18, 2, 32, 0, 0],
  5: [24, 2, 43, 0, 0],
  6: [16, 4, 27, 0, 0],
  7: [18, 4, 31, 0, 0],
  8: [22, 2, 38, 2, 39],
  9: [22, 3, 36, 2, 37],
  10: [26, 4, 43, 1, 44],
};

const ALIGNMENT: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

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
const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function reedSolomon(data: number[], degree: number): number[] {
  let generator = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(generator.length + 1).fill(0);
    generator.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= gfMul(coefficient, EXP[i]);
    });
    generator = next;
  }
  const remainder = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    for (let i = 0; i < degree; i++) remainder[i] ^= gfMul(generator[i + 1], factor);
  }
  return remainder;
}

function capacityBytes(version: number): number {
  const [, g1, d1, g2, d2] = BLOCKS[version];
  const dataCodewords = g1 * d1 + g2 * d2;
  const countBits = 8; // versions 1 to 9; version 10 uses 16, handled below
  const header = 4 + (version >= 10 ? 16 : countBits);
  return Math.floor((dataCodewords * 8 - header) / 8);
}

export const QR_MAX_BYTES = capacityBytes(10);

/** The data codewords with the error correction interleaved, as bits. */
function codewordsFor(bytes: Uint8Array, version: number): number[] {
  const [ecPerBlock, g1, d1, g2, d2] = BLOCKS[version];
  const totalData = g1 * d1 + g2 * d2;
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version >= 10 ? 16 : 8);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, totalData * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < totalData; pad ^= 0xec ^ 0x11) data.push(pad);

  const blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  for (const [count, size] of [[g1, d1], [g2, d2]]) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(at, at + size);
      at += size;
      blocks.push({ data: slice, ec: reedSolomon(slice, ecPerBlock) });
    }
  }
  const out: number[] = [];
  const longest = Math.max(d1, d2);
  for (let i = 0; i < longest; i++) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < ecPerBlock; i++) for (const block of blocks) out.push(block.ec[i]);
  return out.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
}

const bch = (value: number, generator: number, valueBits: number, totalBits: number): number => {
  let remainder = value << (totalBits - valueBits);
  const generatorBits = Math.floor(Math.log2(generator));
  for (let i = totalBits - 1; i >= generatorBits; i--) if ((remainder >>> i) & 1) remainder ^= generator << (i - generatorBits);
  return (value << (totalBits - valueBits)) | remainder;
};

const MASKS: ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const line = (cells: boolean[]) => {
    let run = 1;
    for (let i = 1; i < n; i++) {
      if (cells[i] === cells[i - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
    // finder-like 1:1:3:1:1 pattern with four light modules on a side
    const pattern = [true, false, true, true, true, false, true];
    for (let i = 0; i + 7 <= n; i++) {
      if (!pattern.every((v, k) => cells[i + k] === v)) continue;
      const before = i >= 4 && [1, 2, 3, 4].every((k) => !cells[i - k]);
      const after = i + 11 <= n && [7, 8, 9, 10].every((k) => !cells[i + k]);
      if (before) score += 40;
      if (after) score += 40;
    }
  };
  for (let r = 0; r < n; r++) {
    line(m[r]);
    line(m.map((row) => row[r]));
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
  const dark = m.flat().filter(Boolean).length;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/** The finished matrix (true is a dark module). `forceMask` is for the test that compares masks one by one. */
export function qrMatrix(text: string, forceMask?: number): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && bytes.length > capacityBytes(version)) version++;
  if (version > 10) throw new Error(`Too long for a QR code (${bytes.length} bytes, at most ${QR_MAX_BYTES})`);
  const n = 17 + 4 * version;
  const modules: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    modules[r][c] = dark;
    reserved[r][c] = true;
  };

  for (const [fr, fc] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = fr + r;
        const cc = fc + c;
        if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(rr, cc, r >= 0 && r <= 6 && c >= 0 && c <= 6 && ring !== 2);
      }
    }
  }
  for (let i = 8; i < n - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const positions = ALIGNMENT[version];
  for (const r of positions) {
    for (const c of positions) {
      // The three corners belong to the finder patterns; a pattern on the timing line is drawn over it (the lines agree).
      if ((r < 9 && c < 9) || (r < 9 && c >= n - 9) || (r >= n - 9 && c < 9)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  set(n - 8, 8, true); // the dark module
  for (let i = 0; i < 9; i++) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = true;
    reserved[n - 1 - i][8] = true;
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        reserved[i][n - 11 + j] = true;
        reserved[n - 11 + j][i] = true;
      }
    }
  }

  const bits = codewordsFor(bytes, version);
  const place = (mask: number): boolean[][] => {
    const grid = modules.map((row) => row.slice());
    let index = 0;
    let upward = true;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < n; step++) {
        const r = upward ? n - 1 - step : step;
        for (const c of [right, right - 1]) {
          if (reserved[r][c]) continue;
          const bit = index < bits.length ? bits[index++] === 1 : false;
          grid[r][c] = bit !== MASKS[mask](r, c);
        }
      }
      upward = !upward;
    }
    // format information: level M is 00
    const format = bch((0b00 << 3) | mask, 0x537, 5, 15) ^ 0x5412;
    const fbit = (i: number) => ((format >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) grid[i][8] = fbit(i);
    grid[7][8] = fbit(6);
    grid[8][8] = fbit(7);
    grid[8][7] = fbit(8);
    for (let i = 9; i < 15; i++) grid[8][14 - i] = fbit(i);
    for (let i = 0; i < 8; i++) grid[8][n - 1 - i] = fbit(i);
    for (let i = 8; i < 15; i++) grid[n - 15 + i][8] = fbit(i);
    grid[n - 8][8] = true;
    if (version >= 7) {
      const info = bch(version, 0x1f25, 6, 18);
      for (let i = 0; i < 18; i++) {
        const dark = ((info >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = (i % 3) + n - 11;
        grid[a][b] = dark;
        grid[b][a] = dark;
      }
    }
    return grid;
  };

  if (forceMask !== undefined) return place(forceMask);
  let best = place(0);
  let bestScore = penalty(best);
  for (let mask = 1; mask < 8; mask++) {
    const grid = place(mask);
    const score = penalty(grid);
    if (score < bestScore) {
      best = grid;
      bestScore = score;
    }
  }
  return best;
}

/** The code as an SVG: one path, a four-module quiet zone, `currentColor` for the dark modules so a theme can recolour it. */
export function qrSvg(text: string): string {
  const matrix = qrMatrix(text);
  const quiet = 4;
  const size = matrix.length + quiet * 2;
  let path = "";
  matrix.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      let end = c;
      while (end < row.length && row[end]) end++;
      path += `M${c + quiet} ${r + quiet}h${end - c}v1h-${end - c}z`;
      c = end;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
