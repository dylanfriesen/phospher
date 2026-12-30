// The optional account: carries templates, looks, stars, song pins and dial settings between devices.
// Nothing here runs until someone signs in, and signing out leaves everything on the device.

import { sanitize, DEFAULTS } from './settings.js';

const KEY = 'phosphor.account.v1';
/** What is kept in the account -> where the page stores it. */
const PLACES = { templates: 'phosphor.templates.v1', looks: 'phosphor.looks.v1', pins: 'phosphor.pins.v1', stars: 'phosphor.stars.v1' };
/** About this screen and its speakers, so it stays on the device. */
const DEVICE = ['delay', 'ultraLayout', 'clips'];

const byName = (first, second) => {
  const out = new Map();
  for (const t of [...first, ...second]) {
    const have = out.get(t.name);
    if (!have || (t.saved || 0) > (have.saved || 0)) out.set(t.name, t);
  }
  return [...out.values()];
};
/** Both sides changed (or this device is new to the account): keep everything from both. */
export const MERGE = {
  templates: (mine, theirs) => byName(theirs, mine),
  looks: (mine, theirs) => byName(theirs, mine),
  pins: (mine, theirs) => ({ ...theirs, ...mine }),
  stars: (mine, theirs) => [...new Set([...theirs, ...mine])],
  settings: (mine, theirs) => theirs,
};

export class Account extends EventTarget {
  /**
   * `setup()` gives the settings to keep (your own, not Auto show's), `apply(s)` puts some in place,
   * `changed(key)` hears what came in.
   */
  constructor({ store = globalThis.localStorage, fetcher = (...a) => fetch(...a), setup, apply, changed }) {
    super();
    Object.assign(this, { store, fetch: fetcher, setup, apply, changed });
    this.available = false;
    this.error = '';
    try {
      this.me = JSON.parse(store.getItem(KEY));
    } catch {
      this.me = null;
    }
  }

  keep() {
    if (this.me) this.store.setItem(KEY, JSON.stringify(this.me));
    else this.store.removeItem(KEY);
    this.dispatchEvent(new Event('change'));
  }

  async call(path, data) {
    const headers = this.me ? { Authorization: `Bearer ${this.me.token}` } : {};
    if (data) headers['Content-Type'] = 'application/json';
    let r;
    try {
      r = await this.fetch(`/api/${path}`, { method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data), signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error('Could not reach the Phosphor server.');
    }
    const d = await r.json().catch(() => ({}));
    if (r.ok) return d;
    const e = Object.assign(new Error(d.error || `The server answered ${r.status}.`), { status: r.status, current: d.current });
    if (r.status === 401 && this.me && headers.Authorization === `Bearer ${this.me.token}`) {
      this.me = null; // signed out elsewhere, or the account is gone
      this.keep();
    }
    throw e;
  }

  /** Is there a server at all? The page also runs without one. */
  async probe() {
    try {
      const r = await this.fetch('/api/health', { signal: AbortSignal.timeout(6000) });
      this.available = r.ok && (await r.json()).ok === true;
    } catch {
      this.available = false;
    }
    return this.available;
  }

  async enter(kind, name, password) {
    const d = await this.call(kind === 'new' ? 'signup' : 'signin', { name, password });
    this.me = { name: d.name, token: d.token, seen: {} };
    this.keep();
    await this.sync({ settings: true });
  }
  async leave(everywhere = false) {
    const p = this.call('signout', { everywhere });
    if (everywhere) await p; // only say so if it worked
    else p.catch(() => {});
    this.me = null;
    this.keep();
  }
  async newPassword(password, next) {
    this.me.token = (await this.call('password', { password, next })).token;
    this.keep();
  }
  async erase(password) {
    await this.call('delete', { password });
    this.me = null;
    this.keep();
  }

  read(key) {
    if (key === 'settings') {
      const s = this.setup();
      return Object.fromEntries(Object.keys(DEFAULTS).filter((k) => !DEVICE.includes(k) && k in s).map((k) => [k, s[k]]));
    }
    try {
      const v = JSON.parse(this.store.getItem(PLACES[key]));
      return v && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  }
  write(key, v) {
    if (key === 'settings') {
      this.apply(Object.fromEntries(Object.entries(sanitize(v)).filter(([k]) => !DEVICE.includes(k))));
    } else this.store.setItem(PLACES[key], JSON.stringify(v));
    this.changed?.(key);
  }

  /** Bring both sides in line. Settings only come in when asked: dials must not move while you watch. */
  sync(opts = {}) {
    this.again = this.again || opts.settings;
    return (this.syncing ??= this.run().finally(() => (this.syncing = null)));
  }
  async run() {
    const me = this.me;
    if (!me) return;
    const pull = this.again;
    this.again = false;
    const { data } = await this.call('data');
    for (const key of [...Object.keys(PLACES), 'settings']) {
      if (this.me !== me) return;
      let theirs = data[key];
      for (let i = 0; i < 3; i++) {
        const seen = me.seen[key], mine = this.read(key), text = mine && JSON.stringify(mine);
        const here = !!mine && text !== seen?.text, there = !!theirs && theirs.rev !== seen?.rev;
        if (there && key === 'settings' && !pull) break;
        if (!here && !there) break;
        let value = mine;
        if (there) {
          value = !mine || (seen && !here) ? theirs.value : MERGE[key](mine, theirs.value);
          if (JSON.stringify(value) !== text) this.write(key, value);
        }
        const now = this.read(key), same = there && JSON.stringify(theirs.value) === JSON.stringify(now);
        if (same) {
          me.seen[key] = { rev: theirs.rev, text: JSON.stringify(now) };
          break;
        }
        try {
          const { rev } = await this.call('data', { key, value: now, base: theirs?.rev || 0 });
          me.seen[key] = { rev, text: JSON.stringify(now) };
          break;
        } catch (e) {
          if (e.status !== 409) throw e;
          theirs = e.current; // another device got there first: take that in and try again
        }
      }
    }
    me.at = Date.now();
    if (this.me === me) this.keep();
  }

  /** Watch for changes here, and look for changes from elsewhere when you come back to the page. */
  start() {
    // Signed in, out or as someone else in another tab: follow it, or this tab would act for the old account.
    globalThis.addEventListener?.('storage', (e) => {
      if (e.key !== KEY) return;
      const next = JSON.parse(e.newValue || 'null');
      if (next?.token === this.me?.token) return void (next && Object.assign(this.me, next));
      this.me = next;
      this.dispatchEvent(new Event('change'));
    });
    let last = '', still = true;
    const look = () => JSON.stringify([...Object.values(PLACES).map((k) => this.store.getItem(k)), this.read('settings')]);
    const go = (o) => this.sync(o).then(() => (this.error = ''), (e) => (this.error = e.message)).then(() => this.dispatchEvent(new Event('change')));
    last = look();
    setInterval(() => {
      if (!this.me || document.hidden) return;
      const now = look();
      if (now !== last) still = false; // still being changed: wait until it settles
      else if (!still) {
        still = true;
        go();
      }
      last = now;
    }, 2500);
    document.addEventListener('visibilitychange', () => !document.hidden && this.me && go());
    if (this.me) go({ settings: true });
  }
}
