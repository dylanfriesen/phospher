// Built-in signal: slowly morphing XY figures, written into the same buffer real audio uses.

import { lerp } from './util.js';

const TAU = Math.PI * 2;
const out = { x: 0, y: 0 };

// Each scene maps (time, beam phase) to an XY point in [-1, 1].
const SCENES = [
  // Lissajous 3:2, rotating in depth as the phase drifts.
  (t, th) => {
    out.x = Math.sin(3 * th + t * 0.7);
    out.y = Math.sin(2 * th);
  },
  // (2,5) torus knot, spun around the X axis for a 3D feel.
  (t, th) => {
    const r = 0.62 + 0.3 * Math.cos(5 * th);
    const z = 0.3 * Math.sin(5 * th);
    const x = r * Math.cos(2 * th);
    const y = r * Math.sin(2 * th);
    const a = t * 0.55;
    out.x = x;
    out.y = y * Math.cos(a) - z * Math.sin(a) * 1.4;
  },
  // Five-petal rose, turning.
  (t, th) => {
    const r = Math.cos(5 * th) * 0.95;
    const a = th + t * 0.25;
    out.x = r * Math.cos(a);
    out.y = r * Math.sin(a);
  },
  // A heart that beats.
  (t, th) => {
    const s = Math.sin(th);
    const beat = 1 + 0.08 * Math.exp(-((t * 1.4) % 1) * 9);
    out.x = ((16 * s * s * s) / 17) * beat;
    out.y = ((13 * Math.cos(th) - 5 * Math.cos(2 * th) - 2 * Math.cos(3 * th) - Math.cos(4 * th)) / 17 + 0.12) * beat;
  },
  // Lissajous 5:4 breathing.
  (t, th) => {
    out.x = Math.sin(5 * th + t * 0.9);
    out.y = Math.sin(4 * th) * (0.82 + 0.18 * Math.sin(t * 1.7));
  },
];

const smooth = (k) => k * k * (3 - 2 * k);

export class Demo {
  constructor() {
    this.t = 0;
    this.th = 0;
    this.f = 55;
    this.sceneDur = 11;
    this.L = new Float32Array(8192);
    this.R = new Float32Array(8192);
    this.bands = { bass: 0, beat: 0 };
  }

  generate(buf, dt) {
    const sr = buf.sampleRate || 48000;
    const n = Math.min(8192, Math.round(dt * sr));
    if (n <= 0) return;
    const fade = 1.8 / this.sceneDur;
    const step = (TAU * this.f) / sr;
    for (let i = 0; i < n; i++) {
      this.t += 1 / sr;
      this.th += step;
      if (this.th > TAU * 64) this.th -= TAU * 64;
      const t = this.t;
      const idx = Math.floor(t / this.sceneDur) % SCENES.length;
      const ph = (t % this.sceneDur) / this.sceneDur;
      SCENES[idx](t, this.th);
      let x = out.x,
        y = out.y;
      if (ph > 1 - fade) {
        const k = smooth((ph - (1 - fade)) / fade);
        SCENES[(idx + 1) % SCENES.length](t, this.th);
        x = lerp(x, out.x, k);
        y = lerp(y, out.y, k);
      }
      // A touch of noise so it reads as an analogue signal.
      this.L[i] = x * 0.82 + (Math.random() - 0.5) * 0.004;
      this.R[i] = y * 0.82 + (Math.random() - 0.5) * 0.004;
    }
    buf.write(this.L.subarray(0, n), this.R.subarray(0, n));

    const pulse = Math.exp(-((this.t * 1.6) % 1) * 7);
    this.bands.bass = 0.3 + 0.5 * pulse;
    this.bands.beat = pulse > 0.85 ? 1 : this.bands.beat * Math.pow(0.02, dt);
    // A "hit" on each heartbeat, harder on every fourth, so the echo rings can be tried without music.
    const beatN = Math.floor(this.t * 1.6);
    this.bands.hit = beatN !== this.lastBeatN ? (beatN % 4 === 0 ? 1 : 0.55) : 0;
    this.lastBeatN = beatN;
    // And a pretend song for Drop: 7 s calm, 4 s of build-up, 9 s of drop.
    const p = this.t % 20;
    this.bands.demoDrop = { level: p > 11 ? 1 : 0, build: p > 7 && p <= 11 ? (p - 7) / 4 : 0 };
  }
}
