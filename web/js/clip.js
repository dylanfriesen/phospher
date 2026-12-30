// Keeps the last stretch of picture and sound ready as compressed video, so a clip can be saved after the fact.

import { writeMp4 } from './mp4.js';

const FPS = 60;
const KEY_EVERY = 1; // seconds: a clip can only start on a key frame
export const CLIP_SECONDS = 15;
const MAX_SOUNDS = 1000; // about 20 s: AAC makes 47 packets a second, Opus 50

export const clipsSupported = () => typeof VideoEncoder === 'function' && typeof OffscreenCanvas === 'function';

export class ClipRecorder {
  constructor() {
    this.video = []; // { t (µs), key, data }
    this.audio = [];
    this.on = false;
    this.lastFrame = -1;
    this.lastKey = -1e9;
  }

  async start(portrait) {
    if (this.on || !clipsSupported()) return;
    this.on = true;
    const run = (this.run = {});
    this.video = [];
    this.audio = [];
    this.lastFrame = this.lastKey = -1e9;
    const [w, h] = portrait ? [1080, 1920] : [1920, 1080];
    const base = { width: w, height: h, framerate: FPS, bitrate: 4_700_000, latencyMode: 'realtime', avc: { format: 'avc' } };
    let config = null;
    for (const codec of ['avc1.64002a', 'avc1.4d002a', 'avc1.42002a'])
      for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
        if (config) break;
        const c = { ...base, codec, hardwareAcceleration };
        if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) config = c;
      }
    if (this.run !== run) return;
    if (!config) {
      this.on = false;
      throw new Error('This browser cannot encode video.');
    }
    this.w = w;
    this.h = h;
    this.portrait = portrait;
    this.canvas = new OffscreenCanvas(w, h);
    this.g = this.canvas.getContext('2d', { alpha: false });
    this.venc = new VideoEncoder({
      output: (c, meta) => {
        if (this.run !== run) return;
        if (meta?.decoderConfig?.description) this.avcC = bytes(meta.decoderConfig.description);
        this.video.push(copy(c));
        this.trim();
      },
      error: (e) => this.run === run && this.fail(e),
    });
    this.venc.configure(config);
  }

  fail(e) {
    console.warn('Clip recorder stopped:', e);
    this.stop();
  }

  stop() {
    this.on = false;
    this.run = null;
    for (const e of [this.venc, this.aenc]) if (e && e.state !== 'closed') e.close();
    this.venc = this.aenc = null;
    this.video = [];
    this.audio = [];
  }

  /** Drop what is too old, but always whole groups: the first frame kept must be a key frame. */
  trim() {
    const from = this.video[this.video.length - 1].t - (CLIP_SECONDS + KEY_EVERY) * 1e6;
    let cut = 0;
    for (let i = 1; i < this.video.length && this.video[i].t <= from; i++) if (this.video[i].key) cut = i;
    if (cut) this.video.splice(0, cut);
    const a = this.audio.findIndex((c) => c.t >= from);
    if (a > 0) this.audio.splice(0, a);
  }

  /** Call right after the scope is drawn. `rect` = the scope's centre and half height in canvas pixels (y down). */
  frame(source, rect, now, words) {
    if (!this.on || !this.venc || this.venc.state !== 'configured') return;
    if (now - this.lastFrame < 1 / FPS - 0.003 || this.venc.encodeQueueSize > 4) return; // never hold up the picture
    this.lastFrame = now;
    const { g, w, h } = this;
    // The scope fills the frame whatever panels are open.
    const k = Math.min(h / (2.12 * rect.hh), w / (2.12 * rect.hw));
    g.fillStyle = '#020403';
    g.fillRect(0, 0, w, h);
    g.drawImage(source, w / 2 - rect.cx * k, h / 2 - rect.cy * k, source.width * k, source.height * k);
    if (words) {
      const pad = h * 0.035, size = Math.round(Math.min(w, h) * 0.026);
      g.textBaseline = 'alphabetic';
      g.fillStyle = words.color;
      if (words.title) {
        g.textAlign = 'left';
        g.font = `600 ${size}px system-ui, sans-serif`;
        g.globalAlpha = 0.9;
        g.fillText(words.title, pad, h - pad - size * 1.25, w - 2 * pad);
        g.font = `400 ${size * 0.85}px system-ui, sans-serif`;
        g.globalAlpha = 0.6;
        g.fillText(words.artist, pad, h - pad, w - 2 * pad);
      }
      if (words.lyric) {
        g.textAlign = 'center';
        g.font = `600 ${Math.round(size * 1.7)}px system-ui, sans-serif`;
        g.globalAlpha = 1;
        g.fillText(words.lyric, w / 2, h - pad - size * 3.6, w * 0.92);
      }
      g.globalAlpha = 1;
    }
    const f = new VideoFrame(this.canvas, { timestamp: Math.round(now * 1e6), alpha: 'discard' });
    const key = now - this.lastKey >= KEY_EVERY;
    if (key) this.lastKey = now;
    this.venc.encode(f, { keyFrame: key });
    f.close();
  }

  /** Raw stereo samples as they arrive, `now` in seconds. */
  sound(l, r, rate, now) {
    if (!this.on || typeof AudioEncoder !== 'function') return;
    if (this.rate !== rate || !this.aenc) this.openAudio(rate);
    if (this.aenc?.state !== 'configured') return;
    // Time is counted in samples, so chunks join without gaps; it only jumps if it has drifted from the clock.
    const clock = (now - l.length / rate) * 1e6;
    if (this.at === undefined || Math.abs(clock - this.at) > 120e3) this.at = clock;
    const data = new Float32Array(l.length * 2);
    data.set(l);
    data.set(r, l.length);
    const d = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: l.length, numberOfChannels: 2, timestamp: Math.round(this.at), data });
    this.at += (l.length / rate) * 1e6;
    this.aenc.encode(d);
    d.close();
  }

  openAudio(rate) {
    if (this.aenc && this.aenc.state !== 'closed') this.aenc.close();
    this.rate = rate;
    this.at = undefined;
    this.audio = [];
    this.aconf = null;
    const run = this.run;
    const enc = (this.aenc = new AudioEncoder({
      output: (c, meta) => {
        if (this.run !== run || this.aenc !== enc) return;
        if (meta?.decoderConfig) this.aconf = bytes(meta.decoderConfig.description);
        this.audio.push(copy(c));
        // Sound keeps coming while the tab is hidden and no picture is drawn, so it needs its own limit.
        if (this.audio.length > MAX_SOUNDS) this.audio.splice(0, this.audio.length - MAX_SOUNDS);
      },
      error: (e) => console.warn('Clip sound stopped:', e),
    }));
    (async () => {
      for (const codec of ['mp4a.40.2', 'opus']) {
        const c = { codec, sampleRate: rate, numberOfChannels: 2, bitrate: 160_000 };
        if (!(await AudioEncoder.isConfigSupported(c).catch(() => null))?.supported) continue;
        if (this.aenc === enc && enc.state === 'unconfigured') enc.configure(c);
        this.acodec = codec === 'opus' ? 'opus' : 'aac';
        return;
      }
    })();
  }

  /** The last CLIP_SECONDS as an MP4 file, or null if there is nothing yet. */
  async save() {
    if (!this.on || !this.venc) return null;
    const run = this.run;
    await this.venc.flush();
    if (this.aenc?.state === 'configured') await this.aenc.flush();
    if (this.run !== run) return null;
    return cutClip({ video: this.video, audio: this.audio, width: this.w, height: this.h, avcC: this.avcC, audioCodec: this.acodec, audioConfig: this.aconf, rate: this.rate });
  }
}

const bytes = (b) => (!b ? new Uint8Array(0) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice() : new Uint8Array(b).slice());
function copy(c) {
  const data = new Uint8Array(c.byteLength);
  c.copyTo(data);
  return { t: c.timestamp, key: c.type === 'key', data };
}

/** Pick the frames and sound for the clip and write the file. */
export function cutClip({ video, audio, width, height, avcC, audioCodec, audioConfig, rate }) {
  if (video.length < 2 || !avcC?.length) return null;
  const end = video[video.length - 1].t;
  // Start on a key frame, and after any gap: a hidden tab draws nothing, and that would play as a freeze.
  let first = -1;
  for (let i = video.length - 1, ok = true; i >= 0 && ok; i--) {
    if (video[i].key && end - video[i].t <= (CLIP_SECONDS + 0.6) * 1e6) first = i;
    ok = i === 0 || video[i].t - video[i - 1].t < 1e6;
  }
  if (first < 0) return null;
  const v = video.slice(first), t0 = v[0].t, TS = 90000;
  const tick = (t) => Math.round(((t - t0) * TS) / 1e6);
  const vs = v.map((c, i) => ({ data: c.data, key: c.key, dur: Math.max(1, i + 1 < v.length ? tick(v[i + 1].t) - tick(c.t) : Math.round(TS / 60)) }));
  // Sound must be unbroken from the start of the picture to be in step with it.
  const per = audioCodec === 'opus' ? 960 : 1024, step = (per / (rate || 48000)) * 1e6;
  let a = (audio || []).filter((c) => c.t >= t0 - step / 2 && c.t <= end);
  const broken = a.some((c, i) => i && c.t - a[i - 1].t > step * 3);
  if (!audioConfig || broken || !a.length || a[0].t - t0 > 150e3) a = [];
  return writeMp4({ width, height, avcC, timescale: TS, samples: vs },
    a.length ? { codec: audioCodec, rate: audioCodec === 'opus' ? 48000 : rate, channels: 2, config: audioConfig, samples: a.map((c) => ({ data: c.data, dur: per, key: true })) } : null);
}
