// Hears where a track is: a quiet part, a build-up or a drop. Runs on the same samples the beam draws,
// so it is in step with the picture and doesn't depend on the frame rate.
//
//   level  0..1  how much this is the drop: heavy sub-bass, loud and bright, compared with the rest of the song
//   build  0..1  tension: loud and bright, but the bass is missing
//   growl  0..1+ fast loudness, which follows the wobble of a dubstep bass
//   fired  true for the one frame where a drop lands after a calmer stretch

import { clamp } from './util.js';

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// Rises with one time constant and falls with another, in seconds.
const follow = (v, target, dt, up, down) => v + (target - v) * (1 - Math.exp(-dt / (target > v ? up : down)));

export class DropDetector {
  constructor() {
    this.level = 0;
    this.build = 0;
    this.growl = 0;
    this.fired = false;
    this.calm = 10; // seconds since the last drop: the first one counts too
    this.lp1 = this.lp2 = this.hp1 = this.hp2 = 0;
    this.sub = this.all = this.high = 0; // smoothed loudness of each band
    this.refSub = this.refAll = this.refHigh = 0; // the loudest the song has been lately
  }

  /** Feed the samples a..b of `buf` that arrived over `dt` seconds. */
  update(buf, a, b, dt) {
    this.fired = false;
    const n = b - a, sr = buf.sampleRate;
    if (n > 0) {
      const kl = 1 - Math.exp((-2 * Math.PI * 110) / sr), kh = 1 - Math.exp((-2 * Math.PI * 2500) / sr);
      let es = 0, ea = 0, eh = 0;
      for (let i = a; i < b; i++) {
        const m = (buf.L(i) + buf.R(i)) * 0.5;
        this.lp1 += (m - this.lp1) * kl;
        this.lp2 += (this.lp1 - this.lp2) * kl;
        this.hp1 += (m - this.hp1) * kh;
        const h1 = m - this.hp1;
        this.hp2 += (h1 - this.hp2) * kh;
        const h = h1 - this.hp2;
        es += this.lp2 * this.lp2;
        ea += m * m;
        eh += h * h;
      }
      const t = n / sr, rms = Math.sqrt(ea / n);
      this.fast = follow(this.fast || 0, rms, t, 0.012, 0.05);
      // Slow to fall, so the gaps between kicks don't read as a breakdown.
      this.sub = follow(this.sub, Math.sqrt(es / n), t, 0.09, 0.55);
      this.all = follow(this.all, rms, t, 0.12, 0.5);
      this.high = follow(this.high, Math.sqrt(eh / n), t, 0.12, 0.4);
      if (this.all > 0.002) {
        const fade = Math.pow(0.5, t / 120); // the reference halves in two minutes, for the next, quieter song
        this.refAll = Math.max(this.refAll * fade, this.all);
        // Before the first drop nothing is known about its bass or treble, so ask for a fair share of the loudness.
        this.refSub = Math.max(this.refSub * fade, this.sub, this.refAll * 0.4);
        // The noise of a build-up is often the brightest part of a song, so learn the treble only while there is bass.
        if (this.sub > this.refSub * 0.5) this.refHigh = follow(this.refHigh, this.high, t, 1.5, 15);
        this.refHigh = Math.max(this.refHigh, this.refAll * 0.2);
      }
    } else {
      this.fast = (this.fast || 0) * Math.exp(-dt / 0.1);
      for (const k of ['sub', 'all', 'high']) this[k] *= Math.exp(-dt / 0.5);
    }
    const sub = this.refSub ? this.sub / this.refSub : 0;
    const all = this.refAll ? this.all / this.refAll : 0;
    const high = this.refHigh ? Math.min(1, this.high / this.refHigh) : 0;
    this.growl = this.refAll ? clamp(this.fast / this.refAll, 0, 1.4) : 0;
    // A drop has all three at once: sub, loudness and treble. Once in one it takes more to leave than it took
    // to enter, so a bar with a thinner bass doesn't end it.
    const ease = this.level > 0.5 ? 0.22 : 0;
    const drop = smoothstep(0.5 - ease, 0.75 - ease, sub) * smoothstep(0.55 - ease, 0.8 - ease, all) * smoothstep(0.24, 0.46 - ease * 0.5, high);
    this.steer(drop, smoothstep(0.35, 0.85, 0.3 * all + 0.7 * high) * (1 - smoothstep(0.35, 0.65, sub)), dt);
  }

  /** Move towards a drop and build amount. The demo signal, which has no song in it, calls this directly. */
  steer(drop, build, dt) {
    const before = this.level;
    this.level = follow(this.level, drop, dt, 0.07, 0.8);
    this.build = follow(this.build, build, dt, 0.8, 0.12);
    if (before < 0.5 && this.level >= 0.5) {
      this.fired = this.calm > 1.5;
      this.calm = 0;
    }
    if (this.level < 0.3) this.calm += dt;
  }
}
