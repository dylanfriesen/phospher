// Playback model: polling, local progress interpolation and optimistic
// controls. `DemoPlayer` has the same surface with no network.
import * as api from './api.js';
import { hasToken, NOT_LOGGED_IN } from './auth.js';
import { traceFile, traceUrl } from './art.js';

const REPEAT_NEXT = { off: 'context', context: 'track', track: 'off' };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

class BasePlayer {
  track = null;
  path = null;
  status = '';
  notice = '';

  advance(ms) {
    const t = this.track;
    if (t?.playing) t.progress = Math.min(t.duration || Infinity, t.progress + ms);
  }

  key(name) {
    const t = this.track;
    if (!t) return this.send(name === 'toggle' ? () => api.play() : null);
    switch (name) {
      case 'toggle':
        t.playing = !t.playing;
        return this.send(t.playing ? api.play : api.pause);
      case 'next':
        t.progress = 0;
        return this.send(api.next);
      case 'prev':
        t.progress = 0;
        return this.send(api.previous);
      case 'back':
      case 'forward':
        t.progress = clamp(t.progress + (name === 'back' ? -10000 : 10000), 0, t.duration);
        this.seekTo = t.progress;
        return this.send(() => api.seek(this.seekTo), 'seek');
      case 'louder':
      case 'quieter':
        if (t.volume == null) return;
        t.volume = clamp(t.volume + (name === 'louder' ? 5 : -5), 0, 100);
        this.volumeTo = t.volume;
        return this.send(() => api.volume(this.volumeTo), 'volume');
      case 'shuffle': {
        const on = (t.shuffle = !t.shuffle);
        return this.send(() => api.shuffle(on));
      }
      case 'repeat': {
        const mode = (t.repeat = REPEAT_NEXT[t.repeat] ?? 'off');
        return this.send(() => api.repeat(mode));
      }
    }
  }
}

export class DemoPlayer extends BasePlayer {
  constructor(image) {
    super();
    this.image = image;
    this.track = {
      playing: true,
      title: 'Demo Track',
      artist: 'Phosphor',
      album: '',
      duration: 210000,
      progress: 42000,
      device: 'demo',
      volume: 60,
      shuffle: false,
      repeat: 'off',
    };
  }

  async start() {
    this.path = await traceFile(this.image);
  }

  advance(ms) {
    super.advance(ms);
    if (this.track.progress >= this.track.duration) this.track.progress = 0;
  }

  send() {} // optimistic changes are the whole effect

  stop() {}
}

export class SpotifyPlayer extends BasePlayer {
  queue = Promise.resolve();
  pending = 0; // commands queued or debouncing
  generation = 0; // bumps per command so stale polls are dropped
  debounced = new Map();
  timer = null;
  polledAt = 0;
  artUrl = null;
  stopped = false;
  commandStatus = '';
  commandStatusUntil = 0;
  pollStatus = '';

  async start() {
    await this.poll();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const t of this.debounced.values()) clearTimeout(t);
  }

  schedule(ms) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => this.poll(), ms);
  }

  async poll() {
    if (this.polling) return this.schedule(400);
    this.polling = true;
    this.polledAt = Date.now();
    const generation = this.generation;
    try {
      if (!hasToken()) {
        this.notice = NOT_LOGGED_IN;
        this.track = null;
        this.path = null;
        this.artUrl = null;
        return;
      }
      const raw = await api.getPlayer();
      if (generation !== this.generation || this.pending) return;
      this.notice = '';
      this.track = api.summarise(raw);
      this.pollStatus = raw ? '' : 'no active device: start Spotify somewhere';
      this.loadArt(this.track?.artUrl ?? null);
    } catch (err) {
      this.pollStatus = err.message;
    } finally {
      this.polling = false;
      this.updateStatus();
      // a command overtook this poll: confirm soon instead of at the idle rate
      const overtaken = generation !== this.generation;
      this.schedule(overtaken ? 400 : this.track?.playing ? 2000 : 5000);
    }
  }

  async loadArt(url) {
    if (url === this.artUrl) return;
    this.artUrl = url;
    if (!url) {
      this.path = null;
      return;
    }
    try {
      const path = await traceUrl(url);
      if (this.artUrl === url) this.path = path;
    } catch {
      if (this.artUrl === url) this.artUrl = null; // retry on the next poll
    }
  }

  updateStatus() {
    this.status = Date.now() < this.commandStatusUntil ? this.commandStatus : this.pollStatus;
  }

  advance(ms) {
    super.advance(ms);
    this.updateStatus();
    const t = this.track;
    // the track just ran out: don't wait for the next scheduled poll
    if (t?.playing && t.duration && t.progress >= t.duration && Date.now() - this.polledAt > 1000) {
      this.polledAt = Date.now();
      this.schedule(0);
    }
  }

  /** Queue a command; `slot` debounces held keys (seek, volume). */
  send(call, slot) {
    if (!call || !hasToken()) return;
    this.generation++;
    clearTimeout(this.timer);
    const run = () => {
      this.queue = this.queue.then(async () => {
        try {
          await call();
        } catch (err) {
          this.commandStatus = err.message;
          this.commandStatusUntil = Date.now() + 5000;
          this.updateStatus();
        } finally {
          this.pending--;
          this.generation++;
          if (!this.pending) this.schedule(400);
        }
      });
    };
    if (!slot) {
      this.pending++;
      run();
      return;
    }
    if (this.debounced.has(slot)) clearTimeout(this.debounced.get(slot));
    else this.pending++;
    this.debounced.set(
      slot,
      setTimeout(() => {
        this.debounced.delete(slot);
        run();
      }, 250),
    );
  }
}
