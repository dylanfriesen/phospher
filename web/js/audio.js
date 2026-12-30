// Signal input: a stereo ring buffer, plus capture from a tab, the screen or an input device.

import { clamp } from './util.js';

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

  attach(stream, kind, label) {
    this.detach(true);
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
    tap.port.onmessage = (e) => this.buf.write(e.data.l, e.data.r);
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
    if (this.nodes) {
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
    const binHz = this.ctx.sampleRate / an.fftSize;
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
    const avg = (this.fluxAvg ??= flux);
    const ratio = flux / Math.max(avg, 0.004);
    const bar = 2.6 - 1.4 * sense; // how far above normal a hit has to jump
    if (ratio > bar && flux > 0.012 + 0.02 * (1 - sense) && now - (this.lastHit || 0) > 120) {
      b.hit = Math.min(1, (ratio - bar) / 3 + 0.35);
      this.lastHit = now;
    }
    this.fluxAvg = avg + (flux - avg) * Math.min(1, step * 2.5);
    return b;
  }
}
