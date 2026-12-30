// The screen's side of the phone remote: shows the link, says what is on, and does what the phone asks.

import { settings, set, onChange, sanitize, applyTemplate, templates, STARTERS, MODES, DEFAULTS } from './settings.js';
import { resolveRef } from './show.js';
import { api, explain } from './api.js';
import { normTrack, pickThumb } from './player.js';

const KEY = 'phosphor.remote.v1';
const URI = /^spotify:(track|episode|playlist|album|artist):[A-Za-z0-9]+$/;

export class RemoteHost extends EventTarget {
  constructor({ player, tint, playlists, store = globalThis.localStorage }) {
    super();
    Object.assign(this, { player, tint, playlists, store });
    this.phones = 0;
    this.sent = {};
    this.key = store.getItem(KEY);
    player.addEventListener('state', () => this.soon());
    player.addEventListener('track', () => this.soon());
    onChange(() => this.soon());
  }

  get link() {
    return `${location.origin}/remote.html#${this.key}`;
  }

  /** Open (or reopen) the line. The key is the only thing a phone needs, so it is long and random. */
  open(fresh = false) {
    if (fresh || !this.key) {
      this.key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, '-').replace(/\//g, '_');
      this.store.setItem(KEY, this.key);
      this.close();
    }
    if (this.line) return;
    const line = (this.line = new EventSource(`/api/remote/stream?role=screen&k=${this.key}`));
    line.addEventListener('phones', (e) => {
      this.phones = JSON.parse(e.data).n;
      this.sent = {}; // the server starts empty after a reconnect
      this.soon();
      this.dispatchEvent(new Event('change'));
    });
    line.addEventListener('msg', (e) => this.obey(JSON.parse(e.data)));
    line.addEventListener('replaced', () => this.close()); // another tab is the screen now
  }
  close() {
    this.line?.close();
    this.line = null;
    this.phones = 0;
    this.dispatchEvent(new Event('change'));
  }
  /** Forget the phones: the old link stops working. */
  forget() {
    this.close();
    this.key = null;
    this.store.removeItem(KEY);
  }
  /** Phones paired earlier should find the screen again after a reload. */
  resume() {
    if (this.key) this.open();
  }

  state() {
    const s = this.player.state, t = s.track;
    return {
      track: t && { name: t.name, artists: t.artists, art: t.art, duration: t.duration, uri: t.uri },
      paused: s.paused, volume: s.volume, pos: Math.round(this.player.position), context: s.contextUri,
      settings: { ...settings },
      templates: [...templates().map((x) => ({ ref: `t:${x.name}`, name: x.name })), ...STARTERS.map((x) => ({ ref: `s:${x.id}`, name: x.name }))],
      modes: MODES.map(({ id, label }) => ({ id, label })),
      tint: this.tint().map((v) => Math.round(255 * Math.min(1, v))),
      account: !!this.playlists(),
    };
  }
  soon() {
    if (!this.line || !this.phones || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = 0;
      this.tell(this.state());
    }, 120);
  }
  /** Send only what changed. */
  tell(state) {
    const part = {};
    for (const [k, v] of Object.entries(state)) {
      const s = JSON.stringify(v);
      if (k !== 'pos' && s !== this.sent[k]) (part[k] = v), (this.sent[k] = s);
    }
    if (!Object.keys(part).length) return;
    if ('track' in part || 'paused' in part) part.pos = state.pos;
    fetch('/api/remote/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: this.key, state: part }) }).then((r) => !r.ok && (this.sent = {}), () => (this.sent = {}));
  }

  /** A message from a phone. It holds only what is listed here, and every value is checked. */
  async obey(m) {
    if (!m || typeof m !== 'object') return;
    const p = this.player;
    try {
      if (m.do === 'toggle') p.togglePlay();
      else if (m.do === 'next') p.next();
      else if (m.do === 'prev') p.prev();
      else if (m.do === 'seek' && Number.isFinite(m.v)) p.seek(Math.max(0, m.v));
      else if (m.do === 'volume' && Number.isFinite(m.v)) p.setVolume(Math.min(1, Math.max(0, m.v)));
      else if (m.do === 'set' && Object.hasOwn(DEFAULTS, m.k)) {
        const ok = sanitize({ [m.k]: m.v });
        if (m.k in ok) this.dispatchEvent(new CustomEvent('set', { detail: { key: m.k, value: ok[m.k] } }));
      } else if (m.do === 'template') {
        const t = resolveRef(m.ref);
        if (t) applyTemplate(t.values);
      } else if (m.do === 'play' && URI.test(m.uri)) {
        if (/^spotify:(track|episode):/.test(m.uri)) await p.play({ uris: [m.uri, ...(Array.isArray(m.then) ? m.then.filter((u) => typeof u === 'string' && URI.test(u)).slice(0, 30) : [])] });
        else await p.play({ context: m.uri });
      } else if (m.do === 'search') await this.search(String(m.q || '').trim().slice(0, 100));
    } catch (e) {
      this.tell({ results: { error: explain(e), at: Date.now() } });
    }
  }

  async search(q) {
    const mine = (this.playlists() || []).filter((l) => !q || l.name.toLowerCase().includes(q.toLowerCase())).slice(0, q ? 5 : 50)
      .map((l) => ({ uri: l.uri, name: l.name, sub: 'Playlist', art: pickThumb(l.images) }));
    if (!q) return this.tell({ results: { q, items: mine } });
    const d = await api('/search', { query: { q, type: 'track', limit: 10 } });
    const songs = (d?.tracks?.items || []).filter(Boolean).map((t) => normTrack(t)).map((t) => ({ uri: t.uri, name: t.name, sub: t.artists, art: t.thumb }));
    this.tell({ results: { q, items: [...mine, ...songs] } });
  }
}
