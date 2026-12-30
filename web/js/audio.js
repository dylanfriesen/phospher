// Signal input: a stereo ring buffer, plus capture from a tab, the screen or an input device.

import { clamp } from './util.js';
import { SoftAnalyser } from './soft-analyser.js';

/** The helper on this PC (helper/windows). */
export const HELPER = 'ws://127.0.0.1:8463';

/** Stereo ring buffer with a read cursor that advances in real time, a fixed latency behind the writer. */
export class SignalBuffer {
  constructor(size = 1 << 17) {
    this.size = size;
    this.mask = size - 1;
    this.l = new Float32Array(size);
    this.r = new Float32Array(size);
    this.reset(48000);
  }

  reset(sampleRate) {
    this.sampleRate = sampleRate || this.sampleRate || 48000;
    this.l.fill(0);
    this.r.fill(0);
    this.w = 0;
    this.read = 0;
    this.setFilters(this.filters || {});
  }

  /**
   * Signal conditioning, applied as samples arrive so every mode sees the same signal:
   * ac: a 4 Hz DC blocker (AC coupling); lowpass: a 2-pole Butterworth low-pass in Hz (0 = off).
   */
  setFilters({ ac = false, lowpass = 0 } = {}) {
    this.filters = { ac, lowpass };
    this.dcR = 1 - (2 * Math.PI * 4) / this.sampleRate;
    this.dc = [0, 0, 0, 0]; // x1, y1 for L then R
    this.bq = null;
    if (lowpass > 0 && lowpass < this.sampleRate * 0.45) {
      const w0 = (2 * Math.PI * lowpass) / this.sampleRate;
      const cs = Math.cos(w0), al = Math.sin(w0) / (2 * Math.SQRT1_2);
      const a0 = 1 + al;
      this.bq = { b0: (1 - cs) / 2 / a0, b1: (1 - cs) / a0, b2: (1 - cs) / 2 / a0, a1: (-2 * cs) / a0, a2: (1 - al) / a0 };
      this.bs = [0, 0, 0, 0]; // transposed direct form II state: z1, z2 for L then R
    }
  }

  write(l, r) {
    const m = this.mask;
    const n = l.length;
    const ac = this.filters?.ac, q = this.bq, dc = this.dc, R = this.dcR, z = this.bs;
    for (let i = 0; i < n; i++) {
      let a = l[i], b = r[i];
      if (ac) {
        const ya = a - dc[0] + R * dc[1];
        dc[0] = a; dc[1] = ya; a = ya;
        const yb = b - dc[2] + R * dc[3];
        dc[2] = b; dc[3] = yb; b = yb;
      }
      if (q) {
        const ya = q.b0 * a + z[0];
        z[0] = q.b1 * a - q.a1 * ya + z[1];
        z[1] = q.b2 * a - q.a2 * ya;
        const yb = q.b0 * b + z[2];
        z[2] = q.b1 * b - q.a1 * yb + z[3];
        z[3] = q.b2 * b - q.a2 * yb;
        a = ya; b = yb;
      }
      const j = (this.w + i) & m;
      this.l[j] = a;
      this.r[j] = b;
    }
    this.w += n;
  }

  /** Advance the read cursor by dt seconds, `delay` ms late; returns [start, end) absolute sample indices. */
  advance(dt, delay = 0) {
    const sr = this.sampleRate;
    const latency = Math.round(sr * (0.025 + delay / 1000));
    const target = Math.max(0, this.w - latency);
    let n = Math.round(dt * sr);
    if (Math.abs(target - this.read) > sr * 0.2) this.read = Math.max(0, target - n);
    let end = this.read + n;
    end += Math.round((target - end) * 0.08); // drift correction
    end = clamp(end, this.read, this.w);
    const start = this.read;
    this.read = end;
    return [start, end];
  }

  L(i) {
    return this.l[i & this.mask];
  }
  R(i) {
    return this.r[i & this.mask];
  }
}

/** Holds beats and hits back by the same delay as the picture. */
export class BandDelay {
  constructor() {
    this.queue = [];
    this.out = { bass: 0, beat: 0, hit: 0 };
  }

  /** Put in this frame's bands, get those from `delay` ms ago. A hit is never lost between two frames. */
  next(bands, now, delay) {
    if (!(delay > 0)) {
      this.queue.length = 0;
      return bands;
    }
    this.queue.push({ ...bands, at: now });
    let hit = 0;
    while (this.queue.length && this.queue[0].at <= now - delay / 1000) {
      this.out = this.queue.shift();
      hit = Math.max(hit, this.out.hit || 0);
    }
    return { ...this.out, hit };
  }
}

/** The analyser's bytes (-100..-30 dB) back to amplitudes. */
const AMP = Float32Array.from({ length: 256 }, (_, i) => (i ? 10 ** ((i * 70) / 255 / 20) : 0));
const FRESH = 0.14, SURGE = 0.5;

export class AudioInput extends EventTarget {
  constructor(buffer) {
    super();
    this.buf = buffer;
    this.ctx = null;
    this.stream = null;
    this.nodes = null;
    this.kind = 'none';
    this.label = '';
    this.freq = null;
    this.bands = { bass: 0, beat: 0 };
    this.bassAvg = 0;
    this.lastBeat = 0;
  }

  get active() {
    return !!this.stream;
  }

  // Create the context synchronously inside the click handler, before any await.
  context() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
    }
    if (!this.ready) {
      this.ready = this.ctx.audioWorklet.addModule('/js/tap-worklet.js').catch((e) => {
        this.ready = null; // let the next attempt retry
        throw new Error(`Could not start the audio tap (${e?.message || e}).`);
      });
    }
    return this.ctx;
  }

  /** Attach once the tap is ready; if it can't start, let go of the capture so the browser stops sharing. */
  async start(ready, stream, kind, label) {
    try {
      await ready;
      this.attach(stream, kind, label);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
  }

  async display(currentTab) {
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw new Error('This browser cannot capture tab audio. Use Chrome or Edge, or pick an audio input.');
    const ctx = this.context();
    const ready = this.ready; // this attempt's own promise: a failure clears this.ready for the next one
    ready.catch(() => {}); // reported by start(), if we get that far
    ctx.resume().catch(() => {}); // runs now if we're inside a click; otherwise main arms a resume
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 1, width: { ideal: 320 }, height: { ideal: 180 } },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
        suppressLocalAudioPlayback: false,
      },
      preferCurrentTab: currentTab,
      selfBrowserSurface: currentTab ? 'include' : 'exclude',
      systemAudio: 'include',
      surfaceSwitching: 'include',
    });
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(
        currentTab
          ? 'No audio came through. In the share dialog, leave “Also share tab audio” switched on.'
          : 'No audio came through. Pick a tab with “Share tab audio” on, or the entire screen with “Also share system audio”.'
      );
    }
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
    const label = currentTab ? 'This tab' : surface === 'monitor' ? 'System audio' : surface === 'browser' ? 'Shared tab' : 'Shared audio';
    await this.start(ready, stream, currentTab ? 'tab' : 'display', label);
  }

  async inputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput');
  }

  async useInput(deviceId) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Audio input is not available in this browser.');
    const ctx = this.context();
    const ready = this.ready; // this attempt's own promise: a failure clears this.ready for the next one
    ready.catch(() => {}); // reported by start(), if we get that far
    ctx.resume().catch(() => {}); // runs now if we're inside a click; otherwise main arms a resume
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
    const track = stream.getAudioTracks()[0];
    await this.start(ready, stream, 'input', track?.label?.replace(/\s*\(.*?\)\s*$/, '') || 'Audio input');
  }

  /**
   * Hear this PC through the helper program: no share dialog, no banner, no click. Resolves once connected.
   * If the helper goes away later, it is found again by itself.
   */
  helper(app = 'chrome') {
    return new Promise((ok, no) => {
      const an = new SoftAnalyser();
      const label = app === 'spotify' ? 'Spotify app' : 'This PC';
      const line = { over: false, ws: null, stop: () => ((line.over = true), line.ws?.close()) };
      let known = false, wait = 1000;
      const connect = () => {
        const ws = (line.ws = new WebSocket(`${HELPER}/?app=${app}`));
        ws.binaryType = 'arraybuffer';
        ws.onmessage = (e) => {
          if (line.over) return;
          if (typeof e.data === 'string') {
            const note = JSON.parse(e.data);
            wait = 1000;
            if (!known) {
              known = true;
              this.detach(true);
              this.buf.reset(note.rate);
              this.rate = note.rate;
              this.nodes = { an };
              this.stream = { getTracks: () => [line], getAudioTracks: () => [] };
              this.kind = 'pc';
              this.label = label;
              this.channels = 2;
              this.freq = new Uint8Array(an.frequencyBinCount);
              ok();
            }
            this.waiting = note.state !== 'live';
            this.dispatchEvent(new Event('helper'));
            return;
          }
          const x = new Float32Array(e.data), n = x.length / 2, l = new Float32Array(n), r = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            l[i] = x[2 * i];
            r[i] = x[2 * i + 1];
          }
          this.onsound?.(l, r, this.rate);
          an.write(l, r);
          this.buf.write(l, r);
        };
        ws.onclose = () => {
          if (line.over) return;
          if (!known) {
            line.over = true;
            return no(Object.assign(new Error('The Phosphor helper is not running on this PC, or Chrome blocked the connection.'), { name: 'NoHelper' }));
          }
          this.waiting = true;
          this.dispatchEvent(new Event('helper'));
          setTimeout(() => !line.over && connect(), wait);
          wait = Math.min(15000, wait * 2);
        };
      };
      connect();
    });
  }

  attach(stream, kind, label) {
    this.detach(true);
    this.rate = this.ctx.sampleRate;
    const ctx = this.ctx;
    const src = ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, 'scope-tap', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    tap.port.onmessage = (e) => {
      this.onsound?.(e.data.l, e.data.r, ctx.sampleRate); // unfiltered, for clips
      this.buf.write(e.data.l, e.data.r);
    };
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    an.smoothingTimeConstant = 0.25; // low, so onsets stay sharp
    // The tap must reach the destination to be pulled, but we never play the capture back.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(tap);
    src.connect(an);
    tap.connect(mute);
    mute.connect(ctx.destination);

    this.buf.reset(ctx.sampleRate);
    const track = stream.getAudioTracks()[0];
    track.addEventListener('ended', () => {
      if (this.stream !== stream) return;
      this.detach();
      this.dispatchEvent(new Event('ended'));
    });
    this.nodes = { src, tap, an, mute };
    this.stream = stream;
    this.kind = kind;
    this.label = label;
    this.channels = track.getSettings?.().channelCount || 2;
    this.freq = new Uint8Array(an.frequencyBinCount);
  }

  detach(quiet = false) {
    this.waiting = false;
    if (this.nodes?.tap) {
      const { src, tap, an, mute } = this.nodes;
      tap.port.onmessage = null;
      for (const n of [src, tap, an, mute]) {
        try {
          n.disconnect();
        } catch {}
      }
    }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.nodes = null;
    this.stream = null;
    this.kind = 'none';
    this.label = '';
    if (!quiet) this.buf.reset();
  }

  /**
   * How much of the sound right now is new: `fresh` 0 = it was all there in the last quarter second,
   * 1 = all new. `back`: how much of it came back after dying away.
   * Held notes shimmer (piano strings beat, singers and strings have vibrato), and on a dB scale each
   * shimmer looks like an onset. Compared by amplitude with each pitch's own recent peak, it is not.
   */
  freshness(binHz) {
    const n = Math.min(this.freq.length, Math.ceil(6000 / binHz)), LONG = 20, SKIP = 3;
    if (this.past?.[0]?.length !== n) {
      this.past = Array.from({ length: LONG }, () => new Float32Array(n));
      this.pastAt = 0;
    }
    const cur = this.past[this.pastAt % LONG];
    for (let i = 0; i < n; i++) cur[i] = AMP[this.freq[i]];
    let total = 0, fresh = 0;
    for (let i = Math.max(1, Math.floor(30 / binHz)); i < n; i++) {
      let peak = 0;
      // The last few frames are left out: they already hold the start of this very onset.
      for (let k = SKIP; k < LONG; k++) {
        const v = this.past[(this.pastAt - k + LONG * 2) % LONG][i];
        if (v > peak) peak = v;
      }
      total += cur[i];
      if (cur[i] > peak) fresh += cur[i] - peak;
    }
    // Fast drums come back before their own peak is forgotten, but they die away in between; held notes don't.
    let dip = total;
    this.totals ??= new Float32Array(LONG);
    for (let k = 1; k < 13; k++) dip = Math.min(dip, this.totals[(this.pastAt - k + LONG) % LONG]);
    this.totals[this.pastAt] = total;
    this.pastAt = (this.pastAt + 1) % LONG;
    return total > 0 ? { fresh: fresh / total, back: 1 - dip / total } : { fresh: 0, back: 0 };
  }

  /**
   * Low-band energy, a beat impulse (album-art pulse) and `hit`: the strength (0..1) of a
   * sudden onset this frame, from spectral flux, i.e. how much the kick and snare bands
   * jumped since the last frame, against a running average. `sense` 0..1 lowers the bar.
   */
  update(dt, sense = 0.5) {
    const b = this.bands;
    b.hit = 0;
    if (!this.nodes) {
      b.bass *= 0.9;
      b.beat *= 0.85;
      return b;
    }
    // Analyse at a steady rate, at most about 80 times a second. The analyser smooths per call and
    // flux is a per-call difference, so following a 144 or 240 Hz screen turned noise into false hits.
    this.sinceFft = (this.sinceFft || 0) + dt;
    if (this.sinceFft < 0.012) {
      b.beat *= Math.pow(0.02, dt);
      return b;
    }
    const step = this.sinceFft;
    this.sinceFft = 0;
    const an = this.nodes.an;
    an.getByteFrequencyData(this.freq);
    const binHz = (this.rate || this.ctx.sampleRate) / an.fftSize;
    const top = Math.max(2, Math.ceil(140 / binHz));
    let s = 0;
    for (let i = 1; i <= top; i++) s += this.freq[i];
    const bass = s / (top * 255);
    this.bassAvg += (bass - this.bassAvg) * Math.min(1, step * 1.5);
    const now = performance.now();
    if (bass > this.bassAvg * 1.18 && bass > 0.3 && now - this.lastBeat > 240) {
      b.beat = 1;
      this.lastBeat = now;
    } else {
      b.beat *= Math.pow(0.02, dt);
    }
    b.bass = bass;

    // Onsets: positive change per bin, kick band (30-200 Hz) plus half the snare crack (2-6 kHz).
    const f = this.freq, prev = this.prevFreq || (this.prevFreq = new Uint8Array(f.length));
    const k0 = Math.max(1, Math.floor(30 / binHz)), k1 = Math.ceil(200 / binHz);
    const s0 = Math.floor(2000 / binHz), s1 = Math.min(f.length - 1, Math.ceil(6000 / binHz));
    let flux = 0;
    for (let i = k0; i <= k1; i++) flux += Math.max(0, f[i] - prev[i]);
    flux /= (k1 - k0 + 1) * 255;
    let snare = 0;
    for (let i = s0; i <= s1; i++) snare += Math.max(0, f[i] - prev[i]);
    flux += (0.5 * snare) / ((s1 - s0 + 1) * 255);
    prev.set(f);
    // Coming back after a dip only counts for a strong jump: drums make one, a deep shimmer doesn't.
    this.fluxPeak = Math.max(flux, (this.fluxPeak || 0) * Math.exp(-step * 25));
    const { fresh, back } = this.freshness(binHz);
    const avg = (this.fluxAvg ??= flux);
    const ratio = flux / Math.max(avg, 0.004);
    const bar = 2.6 - 1.4 * sense; // how far above normal a hit has to jump
    if (ratio > bar && flux > 0.012 + 0.02 * (1 - sense)) {
      const power = Math.min(1, (ratio - bar) / 3 + 0.35);
      // The analyser's window slides into a new sound, so its energy can take a frame or two to show.
      this.maybe = { at: now, power: now - (this.maybe?.at ?? -1e9) < 45 ? Math.max(power, this.maybe.power) : power };
    }
    if (this.maybe && now - this.maybe.at < 45 && (fresh > FRESH || (back > SURGE && this.fluxPeak > 0.06)) && now - (this.lastHit || 0) > 120) {
      b.hit = this.maybe.power;
      this.maybe = null;
      this.lastHit = now;
    }
    this.fluxAvg = avg + (flux - avg) * Math.min(1, step * 2.5);
    return b;
  }
}
