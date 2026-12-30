// Playback state and control: the in-browser Web Playback SDK device, or any
// other Spotify Connect device, behind one interface.

import { api, rateLimitedFor } from './api.js';
import { getToken, isLoggedIn } from './auth.js';
import { clamp } from './util.js';

const emptyState = () => ({
  track: null,
  paused: true,
  position: 0,
  duration: 0,
  at: performance.now(),
  deviceId: null,
  deviceName: '',
  deviceType: '',
  volume: 0.7,
  shuffle: false,
  repeat: 'off',
  contextUri: null,
});

export function pickArt(images) {
  if (!images?.length) return null;
  const sorted = [...images].sort((a, b) => (b.width || 0) - (a.width || 0));
  return (sorted.find((i) => (i.width || 640) <= 640) || sorted[0]).url;
}

export function pickThumb(images) {
  if (!images?.length) return null;
  const sorted = [...images].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (sorted.find((i) => (i.width || 0) >= 64) || sorted[sorted.length - 1]).url;
}

export function normTrack(t, albumImages) {
  if (!t) return null;
  const images = t.album?.images?.length ? t.album.images : albumImages || t.images || [];
  return {
    id: t.id || t.uri,
    uri: t.uri,
    name: t.name || 'Unknown',
    artists: (t.artists || []).map((a) => a.name).join(', ') || t.show?.name || '',
    album: t.album?.name || t.show?.name || '',
    albumRef: t.album?.id ? t.album : null, // enough to open the album's page
    art: pickArt(images),
    thumb: pickThumb(images),
    duration: t.duration_ms || 0,
  };
}

function loadSDK() {
  return new Promise((resolve, reject) => {
    if (window.Spotify?.Player) return resolve();
    const timer = setTimeout(() => reject(new Error('The Spotify player took too long to load.')), 20000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      clearTimeout(timer);
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://sdk.scdn.co/spotify-player.js';
    s.async = true;
    s.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Could not load the Spotify player.'));
    };
    document.head.append(s);
  });
}

export class Player extends EventTarget {
  constructor() {
    super();
    this.state = emptyState();
    this.sdk = null;
    this.sdkState = null;
    this.localId = null;
    this.premium = null;
    this.timer = 0;
    this.lastUri = undefined;
    this.started = false;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get position() {
    const s = this.state;
    if (!s.track) return 0;
    if (s.paused) return s.position;
    return Math.min(s.duration || Infinity, s.position + (performance.now() - s.at));
  }

  get isLocal() {
    return !!this.localId && this.state.deviceId === this.localId;
  }

  set(patch) {
    Object.assign(this.state, patch);
    const uri = this.state.track?.uri || null;
    if (uri !== this.lastUri) {
      this.lastUri = uri;
      this.emit('track', this.state.track);
    }
    this.emit('state', this.state);
  }

  start() {
    if (this.started) return;
    this.started = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.poll();
    });
    this.poll();
  }

  schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), ms);
  }

  async poll() {
    clearTimeout(this.timer);
    if (!isLoggedIn()) return; // session ended: stop polling
    const gen = (this.pollGen = (this.pollGen || 0) + 1);
    try {
      const d = await api('/me/player', { query: { additional_types: 'episode' } });
      if (gen !== this.pollGen) return; // a newer poll or a button press has overtaken this answer
      if (!d || !d.device) {
        // Spotify briefly reports "no device" during transfers; clear only if it persists.
        this.empties = (this.empties || 0) + 1;
        if (this.empties >= 2 && !this.isLocal) this.set({ ...emptyState(), volume: this.state.volume });
      } else {
        this.empties = 0;
        this.applyRemote(d);
      }
    } catch (e) {
      if (gen !== this.pollGen) return;
      if (e.status !== 401) console.warn('poll', e);
    }
    this.schedule(this.nextPoll());
  }

  /** Until the next poll: a steady beat, but look right after the song should end, and respect rate limits. */
  nextPoll() {
    const wait = rateLimitedFor();
    if (wait) return wait + 250;
    // Playing in this browser, the SDK reports every change itself; polling only catches the odd leftover.
    let ms = document.hidden ? 15000 : this.isLocal ? 15000 : 2500;
    const s = this.state;
    if (s.track && !s.paused && !this.isLocal && s.duration) {
      const left = s.duration - this.position;
      if (left > 0) ms = Math.min(ms, Math.max(1000, left + 250));
    }
    return ms;
  }

  applyRemote(d) {
    const dev = d.device || {};
    const patch = {
      deviceId: dev.id || null,
      deviceName: dev.id && dev.id === this.localId ? 'This browser' : dev.name || '',
      deviceType: dev.type || '',
      shuffle: !!d.shuffle_state,
      repeat: d.repeat_state || 'off',
      contextUri: d.context?.uri || null,
    };
    if (dev.volume_percent != null) patch.volume = dev.volume_percent / 100;
    // While this browser is the player, the SDK's own events are authoritative for track and position.
    if (!(this.localId && dev.id === this.localId && this.sdkState)) {
      Object.assign(patch, {
        track: normTrack(d.item),
        paused: !d.is_playing,
        position: d.progress_ms || 0,
        duration: d.item?.duration_ms || 0,
        at: performance.now(),
      });
    }
    this.set(patch);
  }

  async initSDK(name = 'Phosphor') {
    await loadSDK();
    const p = new window.Spotify.Player({
      name,
      getOAuthToken: (cb) => {
        getToken()
          .then(cb)
          .catch((e) => this.emit('error', new Error(`Spotify session problem: ${e.message}`)));
      },
      volume: this.state.volume ?? 0.7,
    });
    p.addListener('ready', ({ device_id }) => {
      this.localId = device_id;
      this.emit('local-ready', device_id);
      this.poll();
    });
    p.addListener('not_ready', () => {
      this.localId = null;
      this.sdkState = null;
      this.emit('local-lost');
    });
    p.addListener('player_state_changed', (s) => this.applySDK(s));
    p.addListener('initialization_error', ({ message }) =>
      this.emit('error', new Error(`The Spotify player can’t run in this browser (${message}).`))
    );
    p.addListener('authentication_error', ({ message }) =>
      this.emit('error', new Error(`The Spotify player could not sign in (${message}). Try logging out and back in.`))
    );
    p.addListener('account_error', () => {
      this.premium = false;
      this.emit('error', new Error('Playing in the browser needs Spotify Premium. You can still visualise music playing elsewhere.'));
    });
    p.addListener('playback_error', ({ message }) => this.emit('error', new Error(`Playback error: ${message}`)));
    p.addListener('autoplay_failed', () => this.emit('error', new Error('The browser blocked autoplay. Press play.')));
    this.sdk = p;
    const ok = await p.connect();
    if (!ok) throw new Error('Could not connect the Spotify player.');
  }

  applySDK(s) {
    if (!s) {
      this.sdkState = null;
      this.poll();
      return;
    }
    this.sdkState = s;
    const t = s.track_window?.current_track;
    this.set({
      track: normTrack(t),
      paused: s.paused,
      position: s.position,
      duration: s.duration || t?.duration_ms || 0,
      at: performance.now(),
      deviceId: this.localId,
      deviceName: 'This browser',
      deviceType: 'Computer',
      shuffle: !!s.shuffle,
      repeat: ['off', 'context', 'track'][s.repeat_mode] || 'off',
      contextUri: s.context?.uri || null,
    });
  }

  /** Must run inside a user gesture so browsers allow the SDK to make sound. */
  activate() {
    try {
      this.sdk?.activateElement?.();
    } catch {}
  }

  async run(local, remote, optimistic) {
    // An answer already on its way describes the state before this press: drop it.
    const gen = (this.pollGen = (this.pollGen || 0) + 1);
    clearTimeout(this.timer);
    if (optimistic) this.set(optimistic);
    try {
      if (this.isLocal && this.sdk && local) await local(this.sdk);
      else await remote();
    } catch (e) {
      this.emit('error', e);
    }
    if (gen === this.pollGen) this.schedule(700); // otherwise a newer press or poll does it
  }

  togglePlay() {
    this.activate();
    const s = this.state;
    if (!s.deviceId && !s.track) {
      this.emit('error', new Error('Nothing is queued. Pick a song from the library.'));
      return;
    }
    const pos = this.position;
    const wasPaused = s.paused; // run() updates the state before it sends the command
    return this.run(
      (p) => p.togglePlay(),
      () => api(wasPaused ? '/me/player/play' : '/me/player/pause', { method: 'PUT' }),
      { paused: !wasPaused, position: pos, at: performance.now() }
    );
  }

  next() {
    this.activate();
    return this.run((p) => p.nextTrack(), () => api('/me/player/next', { method: 'POST' }));
  }

  prev() {
    this.activate();
    return this.run((p) => p.previousTrack(), () => api('/me/player/previous', { method: 'POST' }));
  }

  seek(ms) {
    ms = Math.max(0, Math.round(ms));
    return this.run(
      (p) => p.seek(ms),
      () => api('/me/player/seek', { method: 'PUT', query: { position_ms: ms } }),
      { position: ms, at: performance.now() }
    );
  }

  setVolume(v) {
    v = clamp(v, 0, 1);
    return this.run(
      (p) => p.setVolume(v),
      () => api('/me/player/volume', { method: 'PUT', query: { volume_percent: Math.round(v * 100) } }),
      { volume: v }
    );
  }

  setShuffle(on) {
    return this.run(null, () => api('/me/player/shuffle', { method: 'PUT', query: { state: on } }), { shuffle: on });
  }

  cycleRepeat() {
    const order = ['off', 'context', 'track'];
    const next = order[(order.indexOf(this.state.repeat) + 1) % 3];
    return this.run(null, () => api('/me/player/repeat', { method: 'PUT', query: { state: next } }), { repeat: next });
  }

  /** Play a context (playlist/album) or a list of track URIs, on the active device or this browser. */
  async play({ context, uris, offsetUri, offsetPosition } = {}) {
    this.activate();
    const body = {};
    if (context) body.context_uri = context;
    if (uris) body.uris = uris;
    if (offsetUri) body.offset = { uri: offsetUri };
    else if (offsetPosition != null) body.offset = { position: offsetPosition };
    const target = this.state.deviceId || this.localId;
    if (!target) {
      this.emit(
        'error',
        new Error('No Spotify device is available. Open Spotify on a device, or use Chrome or Edge with Premium to play here.')
      );
      return false;
    }
    try {
      await api('/me/player/play', { method: 'PUT', query: { device_id: target }, body });
    } catch (e) {
      if (e.status === 404 && this.localId && target !== this.localId) {
        try {
          await api('/me/player/play', { method: 'PUT', query: { device_id: this.localId }, body });
        } catch (e2) {
          this.emit('error', e2);
          return false;
        }
      } else {
        this.emit('error', e);
        return false;
      }
    }
    setTimeout(() => this.poll(), 700);
    return true;
  }

  /** Add a song after the current one. Resolves to whether Spotify took it. */
  async queue(uri) {
    try {
      await api('/me/player/queue', { method: 'POST', query: { uri, device_id: this.state.deviceId || this.localId } });
      return true;
    } catch (e) {
      this.emit('error', e);
      return false;
    }
  }

  /** Skip n songs ahead. Spotify can't jump within the queue, and replacing it would lose the rest. */
  async skip(n) {
    this.activate();
    try {
      for (let i = 0; i < n; i++) await api('/me/player/next', { method: 'POST' });
    } catch (e) {
      this.emit('error', e);
      return false;
    } finally {
      setTimeout(() => this.poll(), 700);
    }
    return true;
  }

  async devices() {
    const d = await api('/me/player/devices');
    return d?.devices || [];
  }

  async transfer(id) {
    this.activate();
    try {
      await api('/me/player', { method: 'PUT', body: { device_ids: [id], play: !this.state.paused } });
    } catch (e) {
      this.emit('error', e);
    }
    setTimeout(() => this.poll(), 900);
  }
}
