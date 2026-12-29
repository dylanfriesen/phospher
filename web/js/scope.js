// Turns the sample buffer into beam points for the current display mode.

import { clamp } from './util.js';
import { BREAK } from './renderer.js';

const TAU = Math.PI * 2;
const LIM = 1.35;
const c1 = (v) => (v > LIM ? LIM : v < -LIM ? -LIM : v);

// Lanczos-3 weights for U sub-steps between samples: value(i + k/U) = sum_j s[i+j] * W[k][j+2], j = -2..3.
// A real scope draws a continuous analogue signal; this puts the band-limited curve back between samples.
const LANCZOS = new Map();
const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
function lanczos(U) {
  if (LANCZOS.has(U)) return LANCZOS.get(U);
  const rows = [];
  for (let k = 0; k < U; k++) {
    const t = k / U;
    const row = new Float32Array(6);
    let sum = 0;
    for (let j = -2; j <= 3; j++) {
      const x = t - j;
      const v = Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0;
      row[j + 2] = v;
      sum += v;
    }
    for (let j = 0; j < 6; j++) row[j] /= sum;
    rows.push(row);
  }
  LANCZOS.set(U, rows);
  return rows;
}
const winL = new Float32Array(6), winR = new Float32Array(6), winD = new Float32Array(6);

export class ScopeEngine {
  constructor(buf) {
    this.buf = buf;
    this.out = new Float32Array(2 * 40000);
    this.outs = [this.out];
    this.env = 0.3;
    this.levels = { l: 0, r: 0, corr: 0, peak: 0, mono: false, live: false };
    this.monoTime = 0;
    this.gain = 1;
  }

  room(points) {
    if (this.out.length < points * 2) this.out = new Float32Array(Math.ceil(points * 2 * 1.5));
    return this.out;
  }

  /** Returns { count, square, meanSeg } with points in this.out. */
  /** screens: [{mode, divs}]; returns one { count, square, meanSeg, points } per screen. */
  frame(dt, s, cover, bands, now, screens = [{ mode: s.mode }]) {
    const buf = this.buf;
    const [a, b] = buf.advance(dt);
    const n = b - a;

    // Levels and automatic gain from what just arrived.
    let peak = 0, sl = 0, sr = 0, slr = 0, diff = 0;
    for (let i = a; i < b; i++) {
      const l = buf.L(i), r = buf.R(i);
      const al = Math.abs(l), ar = Math.abs(r);
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;
      sl += l * l;
      sr += r * r;
      slr += l * r;
      diff += Math.abs(l - r);
    }
    const L = this.levels;
    if (n > 0) {
      L.l = Math.sqrt(sl / n);
      L.r = Math.sqrt(sr / n);
      L.corr = sl > 1e-9 && sr > 1e-9 ? slr / Math.sqrt(sl * sr) : 0;
      L.peak = peak;
      L.live = peak > 0.002;
      this.monoTime = L.live && diff / n < 1e-5 ? this.monoTime + dt : 0;
      L.mono = this.monoTime > 1.5;
    } else {
      L.l *= 0.9;
      L.r *= 0.9;
      L.live = false;
    }
    if (peak > this.env) this.env += (peak - this.env) * 0.6;
    else this.env *= Math.pow(0.5, dt / 2.5);
    this.env = Math.max(this.env, 0.015);
    const g = (s.autoGain ? clamp(0.9 / this.env, 0.6, 30) : 3) * s.gain;
    this.gain = g;

    // One trace per screen, all from the same stretch of samples.
    return screens.map((sc, k) => {
      this.out = this.outs[k] || (this.outs[k] = new Float32Array(2 * 40000));
      const r = this.build(sc.mode, sc.divs || 10, a, b, g, s, cover, bands, now);
      this.outs[k] = this.out;
      return r;
    });
  }

  /** Beam points for one screen in `mode`, into this.out. */
  build(mode, divs, a, b, g, s, cover, bands, now) {
    const buf = this.buf;
    let count = 0;
    let square = true;

    const U = Math.max(1, Math.min(8, Math.round(s.smooth || 1)));
    const W6 = lanczos(U);

    if (mode === 'xy') {
      const st = Math.max(3, a - 1);
      const o = this.room((b - st + 1) * U);
      for (let i = st; i < b; i++) {
        for (let j = 0; j < 6; j++) {
          winL[j] = buf.L(i + j - 2);
          winR[j] = buf.R(i + j - 2);
        }
        for (let k = 0; k < U; k++) {
          const w = W6[k];
          let l = 0, r = 0;
          for (let j = 0; j < 6; j++) {
            l += winL[j] * w[j];
            r += winR[j] * w[j];
          }
          l *= g;
          r *= g;
          if (s.rotate) {
            o[count * 2] = c1((r - l) * 0.7071);
            o[count * 2 + 1] = c1((l + r) * 0.7071);
          } else {
            o[count * 2] = c1(l);
            o[count * 2 + 1] = c1(r);
          }
          count++;
        }
      }
    } else if (mode === 'phase') {
      const tau = Math.max(1, Math.round(s.tau));
      const st = Math.max(tau + 3, a - 1);
      const o = this.room((b - st + 1) * U);
      for (let i = st; i < b; i++) {
        for (let j = 0; j < 6; j++) {
          const p = i + j - 2;
          winL[j] = buf.L(p) + buf.R(p);
          winD[j] = buf.L(p - tau) + buf.R(p - tau);
        }
        for (let k = 0; k < U; k++) {
          const w = W6[k];
          let m0 = 0, m1 = 0;
          for (let j = 0; j < 6; j++) {
            m0 += winL[j] * w[j];
            m1 += winD[j] * w[j];
          }
          m0 *= 0.5 * g;
          m1 *= 0.5 * g;
          o[count * 2] = c1((m0 - m1) * 0.9);
          o[count * 2 + 1] = c1((m0 + m1) * 0.5);
          count++;
        }
      }
    } else if (mode === 'sweep' || mode === 'polar') {
      square = mode === 'polar';
      const W = clamp(Math.round((s.timeDiv * divs * buf.sampleRate) / 1000), 32, 30000);
      const latest = b - W - 1;
      if (latest > W) {
        // Rising zero-crossing trigger, searched backwards from the newest full window.
        const mid = (i) => buf.L(i) + buf.R(i);
        let trig = latest;
        const hyst = 0.02 / g;
        for (let i = latest, lim = Math.max(1, latest - Math.min(W * 2, 12000)); i > lim; i--) {
          if (mid(i - 1) <= 0 && mid(i) > 0) {
            let ok = false;
            for (let j = i - 1; j > Math.max(0, i - 400); j--) if (mid(j) < -hyst) { ok = true; break; }
            if (ok) { trig = i; break; }
          }
        }
        if (mode === 'sweep') {
          const traces = s.dual ? 2 : 1;
          const o = this.room(traces * (W + 1) + 2);
          for (let tr = 0; tr < traces; tr++) {
            if (tr) { o[count * 2] = BREAK; o[count * 2 + 1] = 0; count++; }
            const off = s.dual ? (tr ? -0.48 : 0.48) : 0;
            const amp = s.dual ? 0.42 : 0.92;
            for (let k = 0; k <= W; k++) {
              const i = trig + k;
              const v = s.dual ? (tr ? buf.R(i) : buf.L(i)) : (buf.L(i) + buf.R(i)) * 0.5;
              o[count * 2] = -1 + (2 * k) / W;
              o[count * 2 + 1] = c1(off + v * g * amp);
              count++;
            }
          }
        } else {
          // The same window is repeated in each of `sym` sectors around the circle.
          const sym = Math.max(1, Math.round(s.symmetry));
          const per = Math.min(W, Math.ceil(16000 / sym));
          const o = this.room(sym * (per + 1) + 2);
          const rot = now * 0.12;
          // The window starts at a zero crossing but ends anywhere, which left a hard radial seam.
          // Crossfade its last stretch into the samples just before its start, so the loop closes.
          const fade = Math.max(8, Math.round(W * 0.12));
          for (let p = 0; p < sym; p++) {
            for (let k = 0; k <= per; k++) {
              const j = Math.floor((k * W) / per);
              const i = trig + j;
              let v = buf.L(i) + buf.R(i);
              const into = j - (W - fade);
              if (into > 0) {
                const t = into / fade;
                const e = t * t * (3 - 2 * t);
                v += (buf.L(i - W) + buf.R(i - W) - v) * e;
              }
              v *= 0.5 * g;
              const ang = rot + ((p + k / per) * TAU) / sym;
              const r = 0.58 + clamp(v * 0.36, -0.5, 0.62);
              o[count * 2] = r * Math.cos(ang);
              o[count * 2 + 1] = r * Math.sin(ang);
              count++;
            }
          }
        }
      }
    } else if (mode === 'cover') {
      const P = cover.sample(now);
      if (P) {
        const N = P.length / 2;
        const shown = Math.max(2, Math.floor(N * cover.reveal(now)));
        const o = this.room(N);
        const pulse = 1 + s.pulse * (bands.beat * 0.045 + bands.bass * 0.03);
        const wob = s.wobble * (cover.kind === 'text' ? 0.025 : 0.11);
        const base = b - shown;
        for (let i = 0; i < shown; i++) {
          const j = base + i;
          const l = j > 0 ? buf.L(j) * g : 0;
          const r = j > 0 ? buf.R(j) * g : 0;
          o[i * 2] = P[i * 2] * pulse + l * wob;
          o[i * 2 + 1] = P[i * 2 + 1] * pulse + r * wob;
        }
        count = shown;
      }
    }

    // Mean segment length (scope units), clamped so blanked jumps don't skew exposure.
    let seg = 0, segs = 0;
    const o = this.out;
    const stride = Math.max(1, Math.floor(count / 2000));
    for (let i = stride; i < count; i += stride) {
      const ax = o[(i - stride) * 2], bx = o[i * 2];
      if (ax > 1e5 || bx > 1e5) continue;
      const d = Math.hypot(bx - ax, o[i * 2 + 1] - o[(i - stride) * 2 + 1]) / stride;
      seg += Math.min(d, 0.04);
      segs++;
    }
    return { count, square, meanSeg: segs ? seg / segs : 0, points: this.out };
  }
}
