// A small QR encoder: byte mode, error correction L, versions 1 to 5 (up to 106 bytes), enough for a link.

const DATA = [0, 19, 34, 55, 80, 108], ECC = [0, 7, 10, 15, 20, 26];

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function parity(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= mul(g, EXP[i]);
    });
    gen = next;
  }
  const rem = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const f = rem[i];
    if (f) gen.forEach((g, j) => (rem[i + j] ^= mul(g, f)));
  }
  return rem.slice(data.length);
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(m) {
  const n = m.length;
  let score = 0, dark = 0;
  const lines = [];
  for (let i = 0; i < n; i++) lines.push(m[i], m.map((row) => row[i]));
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    const s = line.map((v) => (v ? 1 : 0)).join('');
    for (const p of ['10111010000', '00001011101']) for (let i = s.indexOf(p); i >= 0; i = s.indexOf(p, i + 1)) score += 40;
  }
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (m[r][c]) dark++;
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3;
    }
  return score + 10 * Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5);
}

/** Text -> square array of booleans (true = dark), without the quiet border. */
export function qr(text) {
  const bytes = new TextEncoder().encode(text);
  const v = DATA.findIndex((d, i) => i && bytes.length <= d - 2);
  if (v < 0) throw new Error('Too long for a QR code.');
  const n = 17 + 4 * v;

  let bits = '0100' + bytes.length.toString(2).padStart(8, '0') + [...bytes].map((b) => b.toString(2).padStart(8, '0')).join('');
  bits += '0'.repeat(Math.min(4, DATA[v] * 8 - bits.length));
  bits += '0'.repeat((8 - (bits.length % 8)) % 8);
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; data.length < DATA[v]; i++) data.push(i % 2 ? 0x11 : 0xec);
  const stream = [...data, ...parity(data, ECC[v])].map((b) => b.toString(2).padStart(8, '0')).join('');

  const base = Array.from({ length: n }, () => new Array(n).fill(null)); // null = room for data
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++)
      for (let c = -1; c <= 7; c++) {
        if (r0 + r < 0 || c0 + c < 0 || r0 + r >= n || c0 + c >= n) continue;
        const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        base[r0 + r][c0 + c] = d !== 2 && d < 4;
      }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  if (v > 1) for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) base[n - 7 + r][n - 7 + c] = Math.max(Math.abs(r), Math.abs(c)) !== 1;
  for (let i = 8; i < n - 8; i++) base[6][i] = base[i][6] = i % 2 === 0;

  const format = (m, mask) => {
    const d = (1 << 3) | mask; // level L
    let rem = d << 10;
    for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    const f = ((d << 10) | rem) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const on = ((f >> i) & 1) === 1;
      if (i < 6) m[i][8] = on;
      else if (i < 8) m[i + 1][8] = on;
      else m[n - 15 + i][8] = on;
      if (i < 8) m[8][n - 1 - i] = on;
      else if (i < 9) m[8][7] = on;
      else m[8][14 - i] = on;
    }
    m[n - 8][8] = true;
  };
  format(base, 0); // reserves the places

  const path = [];
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) for (const c of [right, right - 1]) {
      const r = up ? n - 1 - i : i;
      if (base[r][c] === null) path.push([r, c]);
    }
  }
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const m = base.map((row) => row.slice());
    path.forEach(([r, c], i) => (m[r][c] = (stream[i] === '1') !== MASKS[mask](r, c)));
    format(m, mask);
    const p = penalty(m);
    if (!best || p < best.p) best = { p, m };
  }
  return best.m;
}
