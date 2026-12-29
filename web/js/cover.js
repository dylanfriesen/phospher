// Holds the traced image the beam is drawing and morphs between images.

import { clamp } from './util.js';

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Cover {
  constructor(N = 4096) {
    this.N = N;
    this.to = null;
    this.from = null;
    this.t0 = 0;
    this.dur = 1.4;
    this.revealT0 = 0;
    this.buf = new Float32Array(N * 2);
  }

  /** Show a new path (exactly N points). The first one is drawn in; later ones morph. */
  show(path, now, dur = 1.5, kind = 'art') {
    if (!path || path.length !== this.N * 2) return;
    this.kind = kind;
    if (!this.to) {
      this.to = path;
      this.revealT0 = now;
      return;
    }
    if (path === this.to) return;
    this.from = Float32Array.from(this.sample(now));
    this.to = path;
    this.t0 = now;
    this.dur = dur;
  }

  /** Fraction of the path drawn so far (the first image is traced in by the beam). */
  reveal(now) {
    return clamp((now - this.revealT0) / 1.8, 0, 1);
  }

  sample(now) {
    if (!this.to) return null;
    const t = this.from ? clamp((now - this.t0) / this.dur, 0, 1) : 1;
    if (t >= 1) {
      this.from = null;
      return this.to;
    }
    // Spin and shrink a little through the middle of the morph.
    const e = ease(t);
    const s = Math.sin(Math.PI * t);
    const ang = s * 0.9;
    const k = 1 - 0.22 * s;
    const c = Math.cos(ang) * k,
      sn = Math.sin(ang) * k;
    const a = this.from,
      b = this.to,
      o = this.buf;
    for (let i = 0; i < o.length; i += 2) {
      if (a[i] > 1e5 || b[i] > 1e5) {
        // Blanked on either side: keep it blanked (lerping a sentinel would draw garbage).
        o[i] = 1e6;
        o[i + 1] = 0;
        continue;
      }
      const x = a[i] + (b[i] - a[i]) * e;
      const y = a[i + 1] + (b[i + 1] - a[i + 1]) * e;
      o[i] = x * c - y * sn;
      o[i + 1] = x * sn + y * c;
    }
    return o;
  }
}
