// Tunnel: rings of the waveform, one after another, rushing out of the distance towards you.

import { clamp, lerp } from './util.js';

const TAU = Math.PI * 2;
const PTS = 240;
const NEAR = 0.32, FAR = 6;

export class Tunnel {
  constructor() {
    this.rings = [];
    this.free = [];
    this.gap = 0;
    this.roll = 0;
    this.way = 0; // how far we have flown: bends the tunnel
  }

  /** Move everything on by dt and start new rings. `read(i)` is the signal, i = 0..PTS-1, in screen units. */
  step(dt, s, { bass, hit, level }, read) {
    const speed = lerp(0.35, 3.2, s.tunSpeed) * (1 + 0.9 * level + 0.35 * bass);
    this.kick = Math.max((this.kick || 0) * Math.exp(-dt * 5), hit);
    const move = dt * speed * (1 + 0.8 * this.kick);
    this.way += move;
    this.roll += dt * (s.tunTwist - 0.5) * 0.8 * (1 + 2 * level);
    for (const r of this.rings) r.z -= move;
    while (this.rings.length && this.rings[0].z < NEAR) this.free.push(this.rings.shift());
    const spacing = (FAR - NEAR) / clamp(Math.round(s.tunRings), 6, 40);
    this.gap += move;
    if (!this.rings.length || this.gap >= spacing) {
      this.gap = this.rings.length ? this.gap % spacing : 0;
      const r = this.free.pop() || { shape: new Float32Array(PTS), pts: new Float32Array((PTS + 1) * 2) };
      for (let i = 0; i < PTS; i++) r.shape[i] = read(i);
      // Close the loop: ease the last stretch into where it started.
      for (let i = 0, n = 28; i < n; i++) {
        const t = i / (n - 1), k = PTS - n + i;
        r.shape[k] = lerp(r.shape[k], r.shape[0], t * t * (3 - 2 * t));
      }
      r.z = FAR - this.gap;
      r.born = this.way - this.gap;
      r.roll = this.roll;
      r.hit = this.kick;
      this.rings.push(r);
    }
  }

  /** The rings as extra traces, plus their mean segment length for the exposure. */
  draw(put) {
    const out = [];
    let seg = 0;
    for (const r of this.rings) {
      const k = 1 / r.z;
      // The tunnel bends: far rings sit where it is heading, and swing in as they come close.
      const bend = 1 - 1 / (1 + (r.z - NEAR) * 0.45);
      const cx = bend * 0.55 * Math.sin(this.way * 0.17 + r.z * 0.12), cy = bend * 0.4 * Math.sin(this.way * 0.23 + 1.3);
      for (let i = 0; i <= PTS; i++) {
        const a = (i / PTS) * TAU + r.roll, rad = (0.62 + clamp(r.shape[i % PTS], -0.4, 0.5)) * k;
        put(r.pts, i, clamp(cx + rad * Math.cos(a), -4, 4), clamp(cy + rad * Math.sin(a), -4, 4));
      }
      const fog = clamp((FAR - r.z) / 2.5, 0, 1) * clamp((1.7 / r.z) ** 2, 0.03, 1);
      const pass = clamp((r.z - NEAR) / 0.22, 0, 1); // don't flash as it goes by
      seg += (TAU * 0.62 * k) / PTS;
      out.push({ points: r.pts, count: PTS + 1, fade: fog * pass * (0.6 + 0.8 * r.hit) * k, soft: 1 + 0.5 * clamp(k - 1, 0, 1.5) });
    }
    // The same light has to cover a longer line up close, so near rings get more of it (the "* k" above).
    const mean = out.length ? seg / out.length : 0, even = mean ? (TAU * 0.62) / PTS / mean : 0;
    for (const x of out) x.fade *= even;
    return { extras: out, meanSeg: Math.min(0.04, mean) };
  }
}
