// Turns the sample buffer into beam points for the current display mode.

import { clamp, lerp } from './util.js';
import { DropDetector } from './drop.js';
import { Spectrum } from './spectrum.js';
import { Tunnel } from './tunnel.js';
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

/** Rotation and Spin turn every picture except the ones that read from left to right. */
export const canTurn = (mode, s) => mode !== 'sweep' && (mode !== 'spectrum' || s.specStyle === 'ring');

export class ScopeEngine {
  constructor(buf) {
    this.buf = buf;
    this.out = new Float32Array(2 * 40000);
    this.outs = [this.out];
    this.env = 0.3;
    this.levels = { l: 0, r: 0, corr: 0, peak: 0, mono: false, live: false };
    this.monoTime = 0;
    this.gain = 1;
    this.measure = { freq: 0, vppL: 0, vppR: 0, trig: 'auto' }; // for the on-screen readout
    this.armed = false;
    this.crossN = 0;
    this.crossT = 0;
    this.drop = new DropDetector();
    this.spectrum = new Spectrum();
    this.tunnel = new Tunnel();
    this.turn = 0; // Polar's rotation
    this.spun = 0;
    this.spin = 0; // extra turning speed from hits in a drop
    this.spinDir = 1;
    this.dropHits = 0;
  }

  room(points) {
    if (this.out.length < points * 2) this.out = new Float32Array(Math.ceil(points * 2 * 1.5));
    return this.out;
  }

  /** Returns { count, square, meanSeg } with points in this.out. */
  /** screens: [{mode, divs}]; returns one { count, square, meanSeg, points } per screen. */
  frame(dt, s, cover, bands, now, screens = [{ mode: s.mode }]) {
    const buf = this.buf;
    const [a, b] = buf.advance(dt, s.delay || 0);
    const n = b - a;
    if (bands.demoDrop) {
      this.drop.steer(bands.demoDrop.level, bands.demoDrop.build, dt);
      this.drop.fired &&= s.drop > 0;
      this.drop.growl = 0.5 + 0.5 * Math.sin(now * 14);
    } else this.drop.update(buf, a, b, dt);
    this.motion(dt, s, bands);
    this.dt = dt;
    // Spin: a steady turn on top of the Rotation dial, up to a full turn in about 5 seconds.
    this.spun = s.spin ? (this.spun + this.dt * s.spin * Math.abs(s.spin) * 1.25) % (Math.PI * 2) : 0;

    // Levels and automatic gain from what just arrived.
    let peak = 0, sl = 0, sr = 0, slr = 0, diff = 0;
    let minL = Infinity, maxL = -Infinity, minR = Infinity, maxR = -Infinity, cross = 0;
    const hys = this.env * 0.08;
    for (let i = a; i < b; i++) {
      const l = buf.L(i), r = buf.R(i);
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      const m = l + r; // rising crossings of the mid signal, with hysteresis: a frequency estimate
      if (this.armed && m > hys) {
        cross++;
        this.armed = false;
      } else if (m < -hys) this.armed = true;
      const al = Math.abs(l), ar = Math.abs(r);
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;
      sl += l * l;
      sr += r * r;
      slr += l * r;
      diff += Math.abs(l - r);
    }
    const M = this.measure;
    if (n > 0) {
      M.vppL = M.vppL * 0.8 + (maxL - minL) * 0.2;
      M.vppR = M.vppR * 0.8 + (maxR - minR) * 0.2;
      this.crossN += cross;
      this.crossT += n / buf.sampleRate;
      if (this.crossT >= 0.5) {
        const f = this.crossN / this.crossT;
        M.freq = f > 15 && f < 12000 ? (M.freq ? M.freq * 0.5 + f * 0.5 : f) : 0;
        this.crossN = 0;
        this.crossT = 0;
      }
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

  /** Turn the Polar circle: a slow drift, and with drop on, a spin that every hit in the drop kicks along. */
  motion(dt, s, bands) {
    const wild = (s.drop || 0) * this.drop.level;
    if (wild > 0.3 && bands.hit > 0) {
      if (++this.dropHits % 8 === 0) this.spinDir = -this.spinDir;
      this.spin = this.spinDir * (1.2 + 2.6 * bands.hit) * wild;
    }
    if (this.drop.fired) this.dropHits = 0;
    this.spin *= Math.exp(-dt * 3.2);
    this.turn = (this.turn + dt * lerp(0.35, 1, s.speed ?? 1) * (0.12 * (1 - 0.5 * (s.drop || 0) * (1 - this.drop.level)) + this.spin + 0.35 * wild * this.spinDir)) % TAU;
  }

  /**
   * The Polar waveform, slowed down. Drawing a new slice of music every frame makes the line race, so
   * below full speed take a new slice only now and then, and let every point glide to it (a critically
   * damped spring, so nothing jerks). Only the shape is slowed: slices are stored at an even loudness, and
   * the caller scales them by how loud the music is right now, or every beat would show up late.
   * `slot` keeps the steady echo rings apart. `read(k)` is the live value; `hit` asks for a new slice at once.
   */
  glide(slot, n, speed, now, read, hit = false) {
    const take = (into) => {
      let e = 0;
      for (let k = 0; k < n; k++) {
        into[k] = read(k);
        e += into[k] * into[k];
      }
      const even = 1 / Math.max(0.03, Math.sqrt(e / n)); // near silence stays near silence
      for (let k = 0; k < n; k++) into[k] *= even;
    };
    const slots = this.slots || (this.slots = []);
    let w = slots[slot];
    if (!w || w.n !== n || now - w.seen > 0.5 || now < w.seen) {
      w = slots[slot] = { n, pos: new Float32Array(n), vel: new Float32Array(n), to: new Float32Array(n), at: now, seen: now };
      take(w.to);
      w.pos.set(w.to);
      return w.pos;
    }
    w.seen = now;
    const hold = 0.03 + 0.5 * Math.pow(1 - speed, 1.6); // seconds each slice is aimed for
    if (hit || now - w.at >= hold) {
      w.at = now;
      take(w.to);
    }
    const om = 4 / hold, ex = Math.exp(-om * this.dt), { pos, vel, to } = w;
    for (let k = 0; k < n; k++) {
      const x = pos[k] - to[k], c = (vel[k] + om * x) * this.dt;
      pos[k] = to[k] + (x + c) * ex;
      vel[k] = (vel[k] - om * c) * ex;
    }
    return pos;
  }

  /** How loud the newest stretch is, as drawn: up at once, down softly (softer at low speed). */
  loudness(b, W, a1, a2, g, speed) {
    const buf = this.buf, n = Math.min(W, Math.round(buf.sampleRate * 0.02), b);
    let e = 0;
    for (let i = b - n; i < b; i++) {
      const v = (buf.L(i) * a1 + buf.R(i) * a2) * 0.5 * g;
      e += v * v;
    }
    const rms = n > 0 ? Math.sqrt(e / n) : 0, was = this.loud || 0;
    return was + (rms - was) * (1 - Math.exp(-this.dt / (rms > was ? 0.004 : 0.03 + 0.05 * (1 - speed))));
  }

  /** Spectrum strokes through `to(x, y)`. Every stroke is cut into equal steps, so tall bars glow like short ones. */
  drawSpectrum(end, s, to) {
    const bars = Math.round(s.specBars), sp = this.spectrum;
    sp.update(this.buf, end, bars, s.specFall, this.dt);
    let cx = 0, cy = 0;
    const move = (x, y) => (to(BREAK, 0), to(x, y), (cx = x), (cy = y));
    const line = (x, y) => {
      const n = Math.max(1, Math.ceil(Math.hypot(x - cx, y - cy) / 0.02));
      for (let i = 1; i <= n; i++) to(cx + ((x - cx) * i) / n, cy + ((y - cy) * i) / n);
      cx = x;
      cy = y;
    };
    if (s.specStyle === 'ring') {
      // Bass at the bottom, treble at the top, the same on both sides.
      const at = (b, r, side) => {
        const a = -Math.PI / 2 + side * ((b + 0.5) / bars) * Math.PI + this.turn * 0.4;
        return [r * Math.cos(a), r * Math.sin(a)];
      };
      const r0 = 0.44 + 0.05 * sp.level[Math.min(2, bars - 1)];
      for (const side of [1, -1])
        for (let b = 0; b < bars; b++) {
          move(...at(b, r0, side));
          line(...at(b, r0 + 0.012 + 0.52 * sp.level[b], side));
          if (s.specPeaks) {
            const r = r0 + 0.035 + 0.52 * sp.peak[b];
            move(...at(b - 0.3, r, side));
            line(...at(b + 0.3, r, side));
          }
        }
      return;
    }
    const w = 1.92 / bars, x0 = -0.96, floor = -0.86, tall = 1.7;
    if (s.specStyle === 'line') {
      move(x0, floor + tall * sp.level[0]);
      for (let b = 0; b < bars; b++) line(x0 + (b + 0.5) * w, floor + tall * sp.level[b]);
      line(x0 + 1.92, floor + tall * sp.level[bars - 1]);
    }
    for (let b = 0; b < bars; b++) {
      const l = x0 + (b + 0.14) * w, r = x0 + (b + 0.86) * w, y = floor + tall * sp.level[b];
      if (s.specStyle === 'bars') {
        move(l, floor);
        line(l, y);
        line(r, y);
        line(r, floor);
      }
      if (s.specPeaks) {
        const p = floor + 0.03 + tall * sp.peak[b];
        move(l, p);
        line(r, p);
      }
    }
  }

  /** Beam points for one screen in `mode`, into this.out. */
  build(mode, divs, a, b, g, s, cover, bands, now) {
    const buf = this.buf;
    let count = 0;
    let square = true;
    // Channel controls: CH1 = left = X, CH2 = right = Y.
    const a1 = s.ch1Gain * (s.ch1Inv ? -1 : 1), a2 = s.ch2Gain * (s.ch2Inv ? -1 : 1);
    const kL = g * a1, kR = g * a2;
    // Screen transform for the square modes: rotate, zoom, then position.
    const zoom = s.zoom || 1;
    const rad = canTurn(mode, s) ? (s.rotation * Math.PI) / 180 + this.spun : 0;
    const tc = Math.cos(rad) * zoom, ts = Math.sin(rad) * zoom, px = s.ch1Pos, py = s.ch2Pos;
    const put = (o, x, y) => {
      o[count * 2] = c1(x * tc - y * ts + px);
      o[count * 2 + 1] = c1(x * ts + y * tc + py);
      count++;
    };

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
        // The first row repeats the last frame's end; only its final point is needed to join up.
        for (let k = i === st ? U - 1 : 0; k < U; k++) {
          const w = W6[k];
          let l = 0, r = 0;
          for (let j = 0; j < 6; j++) {
            l += winL[j] * w[j];
            r += winR[j] * w[j];
          }
          l *= kL;
          r *= kR;
          const x = s.swapXY ? r : l, y = s.swapXY ? l : r;
          if (s.rotate) put(o, (y - x) * 0.7071, (x + y) * 0.7071);
          else put(o, x, y);
        }
      }
    } else if (mode === 'phase') {
      const tau = Math.max(1, Math.round(s.tau));
      const st = Math.max(tau + 3, a - 1);
      const o = this.room((b - st + 1) * U);
      for (let i = st; i < b; i++) {
        for (let j = 0; j < 6; j++) {
          const p = i + j - 2;
          winL[j] = buf.L(p) * a1 + buf.R(p) * a2;
          winD[j] = buf.L(p - tau) * a1 + buf.R(p - tau) * a2;
        }
        for (let k = i === st ? U - 1 : 0; k < U; k++) {
          const w = W6[k];
          let m0 = 0, m1 = 0;
          for (let j = 0; j < 6; j++) {
            m0 += winL[j] * w[j];
            m1 += winD[j] * w[j];
          }
          m0 *= 0.5 * g;
          m1 *= 0.5 * g;
          put(o, (m0 - m1) * 0.9, (m0 + m1) * 0.5);
        }
      }
    } else if (mode === 'sweep' || mode === 'polar') {
      square = mode === 'polar';
      let W = clamp(Math.round((s.timeDiv * divs * buf.sampleRate) / 1000), 32, 30000);
      if (s.mag10 && mode === 'sweep') W = Math.max(16, Math.round(W / 10));
      // Horizontal position: positive moves the trigger point right, showing what came before it.
      const shift = mode === 'sweep' ? Math.round(clamp(s.hPos, -1, 1) * W * 0.5) : 0;
      const latest = b - W - 1 + Math.min(0, shift);
      if (latest > W + Math.abs(shift)) {
        // The trigger: where the chosen source crosses the level in the chosen direction,
        // searched backwards from the newest full window, with hysteresis against noise.
        const src = s.trigSource === 'l' ? (i) => buf.L(i) * a1 : s.trigSource === 'r' ? (i) => buf.R(i) * a2 : (i) => (buf.L(i) * a1 + buf.R(i) * a2) * 0.5;
        const amp0 = mode === 'polar' ? 0.36 : s.dual ? 0.42 : 0.92;
        const T = (mode === 'sweep' ? s.trigLevel : 0) / (amp0 * zoom * g); // level in raw signal units
        const hyst = 0.02 / g;
        const up = s.trigSlope !== 'fall';
        let trig = -1;
        for (let i = latest, lim = Math.max(1, latest - Math.min(W * 2, 12000)); i > lim; i--) {
          const p0 = src(i - 1), p1 = src(i);
          if (up ? p0 < T && p1 >= T : p0 > T && p1 <= T) {
            let ok = false;
            for (let j = i - 1; j > Math.max(0, i - 400); j--) {
              const v = src(j);
              if (up ? v < T - hyst : v > T + hyst) { ok = true; break; }
            }
            if (ok) { trig = i; break; }
          }
        }
        this.measure.trig = trig >= 0 ? 'trig' : s.trigMode === 'normal' ? 'wait' : 'auto';
        if (trig < 0 && s.trigMode === 'normal' && mode === 'sweep') {
          trig = -1; // normal mode: no trigger, no sweep (the last one fades on the phosphor)
        } else if (trig < 0) trig = latest; // auto mode: free-run
        trig -= shift;
        if (trig < 0) {
          // waiting for a trigger: draw nothing this frame
        } else if (mode === 'sweep') {
          const traces = s.dual ? 2 : 1;
          const o = this.room(traces * (W + 1) + 2);
          for (let tr = 0; tr < traces; tr++) {
            if (tr) { o[count * 2] = BREAK; o[count * 2 + 1] = 0; count++; }
            const off = (s.dual ? (tr ? -0.48 : 0.48) : 0) + (tr ? s.ch2Pos : s.ch1Pos);
            const amp = (s.dual ? 0.42 : 0.92) * zoom;
            for (let k = 0; k <= W; k++) {
              const i = trig + k;
              const v = s.dual ? (tr ? buf.R(i) * a2 : buf.L(i) * a1) : (buf.L(i) * a1 + buf.R(i) * a2) * 0.5;
              o[count * 2] = -1 + (2 * k) / W;
              o[count * 2 + 1] = c1(off + v * g * amp);
              count++;
            }
          }
        } else {
          // The same window is repeated in each of `sym` sectors around the circle.
          // Drop: how calm, tense or wild the circle is right now (all neutral when it is off).
          const D = clamp(s.drop || 0, 0, 1), lv = this.drop.level, wild = D * lv, tense = D * this.drop.build * (1 - lv);
          if (lv > 0.5) this.dropShape = true;
          else if (lv < 0.3) this.dropShape = false;
          const growl = this.drop.growl;
          const size = 0.58 * lerp(1, lerp(0.9 - 0.32 * this.drop.build, 0.92 + 0.26 * growl, lv), D); // shrinks in a build, breathes with the bass
          const amp = 0.36 * lerp(1, lerp(0.22, 1.25, lv), D);
          const twist = wild * 1.5 * growl;
          const shiver = tense * tense * 0.03;
          const sym = D > 0 && !this.dropShape ? 1 : Math.max(1, Math.round(s.symmetry));
          const per = Math.min(W, Math.ceil(16000 / sym));
          // Echo: up to four older copies as rings spreading outward. Each is drawn with fewer
          // points, so its beam moves faster and burns dimmer, the way older ripples fade.
          const onHits = s.echoMode !== 'steady';
          const echoes = onHits ? 0 : Math.ceil(clamp(s.echo || 0, 0, 1) * 4 - 1e-6);
          // On hits: the shape punches out for a moment (decays in about 150 ms).
          if (onHits && bands.hit > 0 && (s.echo > 0 || wild > 0)) {
            this.kick = Math.max(this.kickNow(now), bands.hit * lerp(1, lv, D));
            this.kickAt = now;
          }
          const punch = onHits && s.echo > 0 ? 1 + 0.12 * this.kickNow(now) * (0.5 + s.echo) : 1;
          const o = this.room((sym * (per + 1) + 2) * (1 + echoes));
          const rot = this.turn;
          const jolt = wild * 0.05 * this.kickNow(now); // each hit knocks the whole circle about
          const jx = jolt * Math.sin(now * 91), jy = jolt * Math.cos(now * 77);
          // The window starts at a zero crossing but ends anywhere, which left a hard radial seam.
          // Crossfade its last stretch into the samples just before its start, so the loop closes.
          const fade = Math.max(8, Math.round(W * 0.12));
          const spread = lerp(0.08, 0.42, s.reach ?? 0.5);
          for (let e = echoes; e >= 0; e--) {
          if (e < echoes) { o[count * 2] = BREAK; o[count * 2 + 1] = 0; count++; }
          const back = e * Math.round(W * 0.6); // each echo is the waveform from 0.6 windows earlier
          const grow = 1 + e * spread;
          const thin = Math.pow(2.6, e); // fewer points: a faster, dimmer beam (about 1/2.6 per ring)
          const n = Math.max(24, Math.round(per / thin));
          if (trig - back - W < 1) continue;
          const sample = (q) => {
            const j = Math.floor((Math.round((q * per) / n) * W) / per);
            const i = trig - back + j;
            let v = buf.L(i) * a1 + buf.R(i) * a2;
            const into = j - (W - fade);
            if (into > 0) {
              const t = into / fade;
              v += (buf.L(i - W) * a1 + buf.R(i - W) * a2 - v) * t * t * (3 - 2 * t);
            }
            return v * 0.5 * g;
          };
          const speed = clamp(s.speed ?? 1, 0, 1);
          const wave = speed < 1 ? this.glide(e, n + 1, Math.min(1, speed + 0.15 * wild), now, sample, bands.hit > 0) : null;
          if (wave && e === echoes) this.loud = this.loudness(b, W, a1, a2, g, speed);
          for (let p = 0; p < sym; p++) {
            for (let q = 0; q <= n; q++) {
              const k = Math.round((q * per) / n);
              const v = wave ? wave[q] * this.loud : sample(q);
              const ang = rot + e * 0.07 + ((p + k / per) * TAU) / sym + twist * v;
              const r = (size + clamp(v * amp, -size * 0.86, 0.62) + (shiver ? (Math.random() - 0.5) * shiver : 0)) * grow * punch;
              put(o, r * Math.cos(ang) + jx, r * Math.sin(ang) + jy);
            }
          }
          }
        }
      }
    } else if (mode === 'spectrum') {
      square = s.specStyle === 'ring';
      const o = this.room(45000); // the most 128 full-height bars with peaks can need
      if (b > 0) this.drawSpectrum(b, s, (x, y) => {
        if (x > 1e5) {
          o[count * 2] = x;
          o[count * 2 + 1] = 0;
          count++;
        } else if (square) put(o, x, y);
        else {
          o[count * 2] = c1(x);
          o[count * 2 + 1] = c1((y + 0.86) * zoom - 0.86 + py);
          count++;
        }
      });
    } else if (mode === 'tunnel') {
      const W = clamp(Math.round((s.timeDiv * 10 * buf.sampleRate) / 1000), 64, 30000);
      if (b > W + 2) {
        this.tunnel.step(this.dt, s, { bass: bands.bass || 0, hit: bands.hit || 0, level: this.drop.level }, (i) => {
          const j = b - W + Math.floor((i * W) / 240);
          return (buf.L(j) * a1 + buf.R(j) * a2) * 0.5 * g * 0.2;
        });
      }
      const { extras, meanSeg } = this.tunnel.draw((o, i, x, y) => {
        o[i * 2] = x * tc - y * ts + px;
        o[i * 2 + 1] = x * ts + y * tc + py;
      });
      return { count: 0, square, meanSeg, points: this.out, extras, flash: 0 };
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
          const x = P[i * 2], y = P[i * 2 + 1];
          if (x > 1e5) {
            o[count * 2] = x; // blanked: keep the sentinel untouched
            o[count * 2 + 1] = 0;
            count++;
          } else put(o, x * pulse + l * wob, y * pulse + r * wob);
        }
      }
    }

    // Hit rings (Polar, echo on hits): snapshot the shape on each hit, then let each copy burst
    // outward with an ease-out and fade. Harder hits travel further and last longer.
    let extras = null;
    if (mode === 'polar' && s.echoMode !== 'steady' && s.echo > 0) {
      const R = this.ripples || (this.ripples = []);
      // With drop on, quiet parts send out no rings, and the drop itself lands with a burst of three.
      const calm = lerp(1, this.drop.level, s.drop || 0);
      const hit = bands.hit * calm, boom = s.drop > 0 && this.drop.fired;
      if ((boom || (hit > 0 && calm > 0.3)) && count > 2) {
        const n = Math.ceil(count / 2);
        const pts = new Float32Array(n * 2);
        for (let i = 0, j = 0; i < count; i += 2, j++) {
          pts[j * 2] = this.out[i * 2];
          pts[j * 2 + 1] = this.out[i * 2 + 1];
        }
        const spin = Math.random() < 0.5 ? -1 : 1;
        if (boom) for (let j = 0; j < 3; j++) R.push({ pts, buf: new Float32Array(n * 2), n, t0: now + j * 0.11, hit: 1.3 - 0.2 * j, spin });
        else R.push({ pts, buf: new Float32Array(n * 2), n, t0: now, hit, spin });
        const max = 4 + Math.ceil(s.echo * 6); // room for every ring still fading, so none is cut short
        while (R.length > max) R.shift();
      }
      extras = [];
      const px = s.ch1Pos, py = s.ch2Pos;
      // The main shape has to stay readable: rings stay faint until they are clear of it, and share
      // the light when a busy song has many of them out at once.
      const share = 1 / (1 + 0.22 * Math.max(0, R.length - 3));
      for (let k = R.length - 1; k >= 0; k--) {
        const rp = R[k];
        const life = ((0.8 + 1.2 * s.echo) * (0.7 + 0.5 * rp.hit)) / lerp(0.6, 1, s.speed ?? 1);
        const t = (now - rp.t0) / life;
        if (t < 0) continue; // still to come
        if (t >= 1) {
          R.splice(k, 1);
          continue;
        }
        // Burst, then glide: an ease-out gentle enough that the ring is still travelling as it fades.
        const e = (1 - Math.pow(2, -3.5 * t)) / (1 - Math.pow(2, -3.5));
        const grow = 1 + lerp(0.7, 4.3, s.reach ?? 0.5) * (0.65 + 0.35 * rp.hit) * e;
        const away = clamp((grow - 1.12) / 0.45, 0, 1);
        const ang = rp.spin * 0.12 * e;
        const c = Math.cos(ang) * grow, sn = Math.sin(ang) * grow;
        // Brightness: a quick flash on the hit (first 6%), then a long smooth tail to nothing.
        const env = t < 0.06 ? 1 + 0.6 * (t / 0.06) : 1.6 * Math.pow(1 - (t - 0.06) / 0.94, 2);
        // Diffusion: the beam widens to about 2.5x as the ring travels, like a shockwave spreading out.
        const soft = 1 + 1.5 * Math.pow(t, 1.2);
        // Late in its life the ring shimmers and breaks up instead of just going dark.
        const shimmer = 0.016 * Math.pow(t, 1.6) * (0.5 + rp.hit);
        const src = rp.pts, dst = rp.buf;
        for (let i = 0; i < rp.n; i++) {
          let x = src[i * 2] - px, y = src[i * 2 + 1] - py;
          if (shimmer) {
            x += (Math.random() - 0.5) * shimmer;
            y += (Math.random() - 0.5) * shimmer;
          }
          // Rings may sail past the screen edge as they fade (the main trace is clamped tighter).
          dst[i * 2] = clamp(x * c - y * sn + px, -5, 5);
          dst[i * 2 + 1] = clamp(x * sn + y * c + py, -5, 5);
        }
        extras.push({ points: dst, count: rp.n, fade: env * (0.5 + 0.7 * rp.hit) * share * (0.12 + 0.88 * away * away), soft });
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
    const flash = mode === 'polar' && s.echoMode !== 'steady' && (s.echo > 0 || s.drop > 0) ? this.kickNow(now) : 0;
    return { count, square, meanSeg: segs ? seg / segs : 0, points: this.out, extras, flash };
  }

  /** The current hit punch, decaying from the last hit (0..1). */
  kickNow(now) {
    return (this.kick || 0) * Math.exp(-(now - (this.kickAt || 0)) * 7);
  }
}
