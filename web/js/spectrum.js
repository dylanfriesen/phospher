// The signal's spectrum on a log frequency scale, from the same samples the beam draws (so Delay and the
// demo signal work here too).

import { clamp } from './util.js';

const N = 4096;
const WIN = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
const COS = Float32Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N));
const SIN = Float32Array.from({ length: N / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / N));
const REV = Uint16Array.from({ length: N }, (_, i) => {
  let r = 0;
  for (let b = 1, x = i; b < N; b <<= 1, x >>= 1) r = (r << 1) | (x & 1);
  return r;
});

/** In-place radix-2 FFT of N complex values. */
export function fft(re, im) {
  for (let i = 0; i < N; i++) {
    const j = REV[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1, step = N / len;
    for (let i = 0; i < N; i += len) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], s = -SIN[k * step], a = i + k, b = a + half;
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

const LOW = 32, HIGH = 16000;
const RANGE = 48; // dB from the bottom of the screen to the top
const TILT = 3.5; // dB per octave: music falls off towards the treble, this levels it out

export class Spectrum {
  constructor() {
    this.re = new Float32Array(N);
    this.im = new Float32Array(N);
    this.level = new Float32Array(0); // 0..1 per band
    this.peak = new Float32Array(0);
    this.hold = new Float32Array(0);
    this.ref = -60; // dB of the loudest band lately
  }

  /** Bring `bars` bands up to date with the samples before `end`. `fall` 0..1: how fast they drop. */
  update(buf, end, bars, fall, dt) {
    if (this.level.length !== bars) {
      this.level = new Float32Array(bars);
      this.peak = new Float32Array(bars);
      this.hold = new Float32Array(bars);
    }
    const { re, im } = this, start = end - N;
    for (let i = 0; i < N; i++) {
      const j = start + i;
      re[i] = j >= 0 ? (buf.L(j) + buf.R(j)) * 0.5 * WIN[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    const hz = buf.sampleRate / N, top = Math.min(HIGH, buf.sampleRate * 0.45), oct = Math.log2(top / LOW);
    const raw = this.raw?.length === bars ? this.raw : (this.raw = new Float32Array(bars));
    let loudest = -120;
    for (let b = 0; b < bars; b++) {
      const f0 = LOW * 2 ** ((oct * b) / bars), f1 = LOW * 2 ** ((oct * (b + 1)) / bars);
      const k0 = f0 / hz, k1 = f1 / hz;
      let p = 0;
      if (k1 - k0 < 1.5) {
        // Bass bands are narrower than a bin: read between the bins, or neighbours would move as blocks.
        const k = (k0 + k1) / 2, i = Math.floor(k), t = k - i;
        const at = (n) => re[n] * re[n] + im[n] * im[n];
        p = at(i) * (1 - t) + at(i + 1) * t;
      } else for (let k = Math.ceil(k0); k <= k1 && k < N / 2; k++) p = Math.max(p, re[k] * re[k] + im[k] * im[k]);
      const e = p / (N * N);
      const db = e < 1e-10 ? -200 : 10 * Math.log10(e) + TILT * ((oct * (b + 0.5)) / bars);
      raw[b] = db;
      if (db > loudest) loudest = db;
    }
    // Level itself: quiet songs fill the screen too, but silence stays flat.
    const target = Math.max(loudest, -62);
    this.ref += (target - this.ref) * (1 - Math.exp(-dt / (target > this.ref ? 0.15 : 4)));
    const drop = dt * (0.5 + 5 * fall * fall);
    for (let b = 0; b < bars; b++) {
      const v = clamp((raw[b] - this.ref + RANGE) / RANGE, 0, 1.08);
      const was = this.level[b];
      this.level[b] = v > was ? was + (v - was) * (1 - Math.exp(-dt / 0.018)) : Math.max(v, was - drop * (0.35 + was));
      if (this.level[b] >= this.peak[b]) {
        this.peak[b] = this.level[b];
        this.hold[b] = 0.5;
      } else if ((this.hold[b] -= dt) < 0) this.peak[b] = Math.max(this.level[b], this.peak[b] - dt * 0.7);
    }
  }
}
