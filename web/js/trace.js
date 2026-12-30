// Image → single continuous beam path.
//
// Canny-style edges (blur, Sobel, non-maximum suppression, hysteresis with an
// adaptive threshold), chained into strokes, simplified, ordered so the beam
// travels as little as possible between strokes, then resampled to exactly N
// points so any two paths can morph into each other point-for-point.

const ART_SIZE = 256;

function canvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Fetch album art (i.scdn.co serves CORS *) and return pixels plus a dominant vivid colour. */
export async function loadArt(url) {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) throw new Error(`art ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const c = canvas(ART_SIZE, ART_SIZE);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, ART_SIZE, ART_SIZE);
  bmp.close?.();
  const data = g.getImageData(0, 0, ART_SIZE, ART_SIZE);
  return { data, tint: vividColour(data) };
}

function vividColour(img) {
  const d = img.data;
  let r = 0,
    g = 0,
    b = 0,
    wsum = 0;
  for (let i = 0; i < d.length; i += 16) {
    const R = d[i] / 255,
      G = d[i + 1] / 255,
      B = d[i + 2] / 255;
    const mx = Math.max(R, G, B),
      mn = Math.min(R, G, B);
    const sat = mx > 0 ? (mx - mn) / mx : 0;
    const w = Math.pow(sat, 3) * mx * mx + 1e-4;
    r += R * w;
    g += G * w;
    b += B * w;
    wsum += w;
  }
  r /= wsum;
  g /= wsum;
  b /= wsum;
  const mx = Math.max(r, g, b, 1e-3);
  let t = [r / mx, g / mx, b / mx].map((v) => Math.max(0.12, Math.pow(v, 1.6)));
  const luma = 0.299 * t[0] + 0.587 * t[1] + 0.114 * t[2];
  const k = Math.min(1.6, 0.72 / Math.max(luma, 0.05));
  return t.map((v) => Math.min(1.6, v * k));
}

function blurInPlace(g, w, h, tmp) {
  // separable [1 4 6 4 1] / 16
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = Math.max(0, x - 2),
        xm1 = Math.max(0, x - 1),
        xp1 = Math.min(w - 1, x + 1),
        xp2 = Math.min(w - 1, x + 2);
      tmp[o + x] = (g[o + xm2] + 4 * g[o + xm1] + 6 * g[o + x] + 4 * g[o + xp1] + g[o + xp2]) / 16;
    }
  }
  for (let y = 0; y < h; y++) {
    const ym2 = Math.max(0, y - 2) * w,
      ym1 = Math.max(0, y - 1) * w,
      y0 = y * w,
      yp1 = Math.min(h - 1, y + 1) * w,
      yp2 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) {
      g[y0 + x] = (tmp[ym2 + x] + 4 * tmp[ym1 + x] + 6 * tmp[y0 + x] + 4 * tmp[yp1 + x] + tmp[yp2 + x]) / 16;
    }
  }
}

function edges(img, { target, minHi, blur }) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3] / 255;
    g[i] = ((0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255) * a;
  }
  const tmp = new Float32Array(n);
  for (let k = 0; k < blur; k++) blurInPlace(g, w, h, tmp);

  const mag = new Float32Array(n);
  const dir = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1] + g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1];
      const gy =
        -g[i - w - 1] - 2 * g[i - w] - g[i - w + 1] + g[i + w - 1] + 2 * g[i + w] + g[i + w + 1];
      mag[i] = Math.hypot(gx, gy);
      let a = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (a < 0) a += 180;
      dir[i] = a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3;
    }
  }

  const nms = new Float32Array(n);
  const vals = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < 0.02) continue;
      let a, b;
      switch (dir[i]) {
        case 0: a = mag[i - 1]; b = mag[i + 1]; break;
        case 1: a = mag[i - w - 1]; b = mag[i + w + 1]; break;
        case 2: a = mag[i - w]; b = mag[i + w]; break;
        default: a = mag[i - w + 1]; b = mag[i + w - 1];
      }
      if (m >= a && m >= b) {
        nms[i] = m;
        vals.push(m);
      }
    }
  }
  if (!vals.length) return null;
  vals.sort((p, q) => q - p);
  const hi = Math.max(minHi, vals[Math.min(vals.length - 1, Math.floor(target))]);
  const lo = hi * 0.45;

  const E = new Uint8Array(n);
  const stack = [];
  for (let i = 0; i < n; i++) {
    if (nms[i] >= hi && !E[i]) {
      E[i] = 1;
      stack.push(i);
      while (stack.length) {
        const p = stack.pop();
        const px = p % w;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const qx = px + dx;
            if (qx < 0 || qx >= w) continue;
            const q = p + dy * w + dx;
            if (q < 0 || q >= n || E[q] || nms[q] < lo) continue;
            E[q] = 1;
            stack.push(q);
          }
        }
      }
    }
  }
  return { E, w, h };
}

const NB = [
  [1, 0], [0, 1], [-1, 0], [0, -1],
  [1, 1], [-1, 1], [-1, -1], [1, -1],
];

function chains({ E, w, h }, minLen) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const count = (i) => {
    const x = i % w;
    let c = 0;
    for (const [dx, dy] of NB) {
      const qx = x + dx;
      const q = i + dy * w + dx;
      if (qx >= 0 && qx < w && q >= 0 && q < n && E[q]) c++;
    }
    return c;
  };
  const starts = [];
  const rest = [];
  for (let i = 0; i < n; i++) if (E[i]) (count(i) === 1 ? starts : rest).push(i);

  const out = [];
  const walk = (p) => {
    const pts = [p];
    seen[p] = 1;
    let cur = p,
      pdx = 0,
      pdy = 0;
    for (;;) {
      const x = cur % w;
      let best = -1,
        bs = -Infinity,
        bdx = 0,
        bdy = 0;
      for (const [dx, dy] of NB) {
        const qx = x + dx;
        const q = cur + dy * w + dx;
        if (qx < 0 || qx >= w || q < 0 || q >= n || !E[q] || seen[q]) continue;
        const score = (dx * pdx + dy * pdy) / Math.hypot(dx, dy) + (dx === 0 || dy === 0 ? 0.25 : 0);
        if (score > bs) {
          bs = score;
          best = q;
          bdx = dx;
          bdy = dy;
        }
      }
      if (best < 0) break;
      seen[best] = 1;
      pts.push(best);
      cur = best;
      pdx = bdx;
      pdy = bdy;
    }
    return pts;
  };
  for (const list of [starts, rest]) {
    for (const p of list) {
      if (seen[p]) continue;
      const c = walk(p);
      if (c.length >= minLen) {
        const xy = new Float32Array(c.length * 2);
        for (let k = 0; k < c.length; k++) {
          xy[k * 2] = c[k] % w;
          xy[k * 2 + 1] = Math.floor(c[k] / w);
        }
        out.push(xy);
      }
    }
  }
  return out;
}

function simplify(xy, eps) {
  const n = xy.length / 2;
  if (n < 3) return xy;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = xy[a * 2], ay = xy[a * 2 + 1], bx = xy[b * 2], by = xy[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((xy[i * 2] - ax) * dy - (xy[i * 2 + 1] - ay) * dx) / len;
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > eps) {
      keep[mi] = 1;
      stack.push([a, mi], [mi, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(xy[i * 2], xy[i * 2 + 1]);
  return Float32Array.from(out);
}

function order(strokes) {
  if (!strokes.length) return strokes;
  const left = strokes.slice().sort((a, b) => b.length - a.length);
  const out = [left.shift()];
  while (left.length) {
    const last = out[out.length - 1];
    const ex = last[last.length - 2], ey = last[last.length - 1];
    let bi = 0, bd = Infinity, rev = false;
    for (let i = 0; i < left.length; i++) {
      const s = left[i];
      const d0 = (s[0] - ex) ** 2 + (s[1] - ey) ** 2;
      const d1 = (s[s.length - 2] - ex) ** 2 + (s[s.length - 1] - ey) ** 2;
      if (d0 < bd) { bd = d0; bi = i; rev = false; }
      if (d1 < bd) { bd = d1; bi = i; rev = true; }
    }
    let s = left.splice(bi, 1)[0];
    if (rev) {
      const r = new Float32Array(s.length);
      for (let k = 0; k < s.length; k += 2) {
        r[k] = s[s.length - 2 - k];
        r[k + 1] = s[s.length - 1 - k];
      }
      s = r;
    }
    out.push(s);
  }
  return out;
}

function strokeLen(s) {
  let L = 0;
  for (let i = 2; i < s.length; i += 2) L += Math.hypot(s[i] - s[i - 2], s[i + 1] - s[i - 1]);
  return L;
}

function countAt(lens, step) {
  let c = 0;
  for (const L of lens) c += L > 0 ? Math.ceil(L / step) + 1 : 1;
  return c;
}

function emit(strokes, lens, step, out) {
  let k = 0;
  for (let si = 0; si < strokes.length; si++) {
    const s = strokes[si];
    const L = lens[si];
    out.push(s[0], s[1]);
    k++;
    if (L <= 0) continue;
    const segs = Math.ceil(L / step);
    const st = L / segs;
    let seg = 0, acc = 0;
    for (let j = 1; j <= segs; j++) {
      const d = j * st;
      while (seg < s.length / 2 - 2) {
        const sl = Math.hypot(s[seg * 2 + 2] - s[seg * 2], s[seg * 2 + 3] - s[seg * 2 + 1]);
        if (acc + sl >= d - 1e-6) break;
        acc += sl;
        seg++;
      }
      const ax = s[seg * 2], ay = s[seg * 2 + 1];
      const bx = s[seg * 2 + 2], by = s[seg * 2 + 3];
      const sl = Math.hypot(bx - ax, by - ay) || 1;
      const t = Math.min(1, Math.max(0, (d - acc) / sl));
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      k++;
    }
  }
  return k;
}

/**
 * Trace an ImageData into a Float32Array of exactly `points` XY pairs in scope units.
 * Returns null when the image has no usable edges.
 */
export function tracePath(img, { detail = 0.55, points = 4096, target, minHi = 0.04, blur = 1, minLen = 6, scale = 0.94 } = {}) {
  const tgt = target ?? 900 + detail * detail * 7200;
  const e = edges(img, { target: tgt, minHi, blur });
  if (!e) return null;
  let strokes = chains(e, minLen);
  if (!strokes.length) return null;
  strokes.sort((a, b) => b.length - a.length);
  let total = 0;
  const kept = [];
  for (const s of strokes) {
    if (total > 16000) break;
    kept.push(s);
    total += s.length / 2;
  }
  strokes = order(kept.map((s) => simplify(s, 0.6)));
  const lens = strokes.map(strokeLen);

  // Largest step that fits in `points`, then pad the remainder with evenly spread duplicates.
  let lo = 1e-3, hi = Math.max(1, lens.reduce((a, b) => a + b, 0));
  for (let it = 0; it < 30; it++) {
    const mid = (lo + hi) / 2;
    if (countAt(lens, mid) > points) lo = mid;
    else hi = mid;
  }
  const pts = [];
  let m = emit(strokes, lens, hi, pts);
  if (m > points) {
    pts.length = points * 2;
    m = points;
  }
  const out = new Float32Array(points * 2);
  const half = Math.max(img.width, img.height) / 2;
  const cx = img.width / 2, cy = img.height / 2;
  const pad = points - m;
  let src = 0, dst = 0;
  const every = pad > 0 ? m / pad : Infinity;
  let nextDup = every / 2;
  for (let i = 0; i < m; i++) {
    const x = ((pts[i * 2] - cx) / half) * scale;
    const y = (-(pts[i * 2 + 1] - cy) / half) * scale;
    out[dst++] = x;
    out[dst++] = y;
    if (i >= nextDup && dst < points * 2) {
      out[dst++] = x;
      out[dst++] = y;
      nextDup += every;
    }
    src++;
  }
  while (dst < points * 2) {
    out[dst] = out[dst - 2];
    out[dst + 1] = out[dst - 1];
    dst += 2;
  }
  return out;
}

const BREAK = 1e6; // same sentinel as the renderer: the beam is blanked across this point

/** One line of lyrics as a beam path along the bottom of the screen; long ones are split over two rows. */
export function lyricPath(text, points = 3000) {
  const W = 1000, H = 190, c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let rows = [text];
  if (text.length > 26 && text.includes(' ')) {
    const gaps = [...text.matchAll(/ /g)].map((m) => m.index).sort((a, b) => Math.abs(a - text.length / 2) - Math.abs(b - text.length / 2));
    rows = [text.slice(0, gaps[0]), text.slice(gaps[0] + 1)];
  }
  let size = rows.length > 1 ? 78 : 96;
  const fit = () => ((g.font = `600 ${size}px ${FONT}`), Math.max(...rows.map((r) => g.measureText(r).width)));
  while (fit() > W * 0.97 && size > 22) size -= 3;
  rows.forEach((r, i) => g.fillText(r, W / 2, H / 2 + (i - (rows.length - 1) / 2) * size * 1.12));
  const p = tracePath(g.getImageData(0, 0, W, H), { target: 60000, minHi: 0.25, blur: 0, minLen: 3, points, scale: 1 });
  if (p) for (let i = 0; i < p.length; i += 2) if (p[i] < BREAK / 10) p[i + 1] -= 0.8;
  return p;
}

/**
 * Spiral scan: an Archimedean spiral from the centre out to the corners. A scope has no
 * brightness input, so brightness comes from dwell time: points are spaced along the spiral
 * by image brightness, so the beam crawls (and burns) over bright areas and races (nearly
 * invisible) across dark ones. A radial zig-zag sized by brightness thickens bright bands.
 * Light-background covers are inverted so the background stays dark, like a scope screen.
 * Returns exactly `points` XY pairs; points outside the square are blanked (BREAK).
 */
export function spiralPath(img, { detail = 0.55, points = 8192, scale = 0.94 } = {}) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  blurInPlace(g, w, h, new Float32Array(n));
  const sorted = Float32Array.from(g).sort();
  const lo = sorted[Math.floor(n * 0.02)];
  const hi = Math.max(lo + 0.05, sorted[Math.floor(n * 0.98)]);
  const invert = sorted[Math.floor(n * 0.5)] > 0.6; // mostly-light cover: draw the dark subject
  const lum = (x, y) => {
    const px = Math.min(w - 1.001, Math.max(0, x)), py = Math.min(h - 1.001, Math.max(0, y));
    const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
    const i = y0 * w + x0;
    const v = g[i] * (1 - fx) * (1 - fy) + g[i + 1] * fx * (1 - fy) + g[i + w] * (1 - fx) * fy + g[i + w + 1] * fx * fy;
    const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
    return invert ? 1 - t : t;
  };

  const turns = Math.round(24 + detail * 56);
  const R = Math.SQRT2; // reach the corners of the square
  const pitch = R / turns;
  // Fine pass: sample the spiral densely at equal arc length and weight each step by brightness.
  const M = 60000;
  const fx = new Float32Array(M), fy = new Float32Array(M), fb = new Float32Array(M), cum = new Float64Array(M);
  let total = 0;
  for (let k = 0; k < M; k++) {
    const u = Math.sqrt((k + 0.5) / M);
    const th = turns * Math.PI * 2 * u;
    const x = u * R * Math.cos(th), y = u * R * Math.sin(th);
    fx[k] = x;
    fy[k] = y;
    const inside = Math.abs(x) <= 1 && Math.abs(y) <= 1;
    const b = inside ? Math.pow(lum((x * 0.5 + 0.5) * (w - 1), (0.5 - y * 0.5) * (h - 1)), 1.3) : 0;
    fb[k] = inside ? b : -1;
    total += inside ? 0.035 + b : 0.002;
    cum[k] = total;
  }
  const out = new Float32Array(points * 2);
  let k = 0;
  for (let i = 0; i < points; i++) {
    const target = ((i + 0.5) / points) * total;
    while (k < M - 1 && cum[k] < target) k++;
    if (fb[k] < 0) {
      out[i * 2] = BREAK;
      out[i * 2 + 1] = 0;
      continue;
    }
    const r = Math.hypot(fx[k], fy[k]) || 1;
    const amp = (i & 1 ? 1 : -1) * fb[k] * 0.45 * pitch;
    out[i * 2] = (fx[k] + (fx[k] / r) * amp) * scale;
    out[i * 2 + 1] = (fy[k] + (fy[k] / r) * amp) * scale;
  }
  return out;
}

const FONT = '"Helvetica Neue", "Inter", "Segoe UI", Arial, "Hiragino Sans", "Noto Sans JP", sans-serif';

/** Render a title card (song + artist) and trace its outlines. */
export function textPath(title, subtitle, points = 4096) {
  const W = 1000, H = 320;
  const c = canvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const t = (title || '').trim().slice(0, 48);
  const sub = (subtitle || '').trim().slice(0, 60);
  let size = 132;
  g.font = `700 ${size}px ${FONT}`;
  while (g.measureText(t).width > W * 0.92 && size > 34) {
    size -= 4;
    g.font = `700 ${size}px ${FONT}`;
  }
  const ty = sub ? H * 0.42 : H * 0.5;
  g.fillText(t, W / 2, ty);
  if (sub) {
    let s2 = Math.min(58, size * 0.48);
    g.font = `400 ${s2}px ${FONT}`;
    while (g.measureText(sub).width > W * 0.88 && s2 > 20) {
      s2 -= 2;
      g.font = `400 ${s2}px ${FONT}`;
    }
    g.fillText(sub.toUpperCase(), W / 2, ty + size * 0.55 + s2 * 0.7);
  }
  const img = g.getImageData(0, 0, W, H);
  return tracePath(img, { target: 60000, minHi: 0.25, blur: 1, minLen: 3, points, scale: 1.18 });
}
