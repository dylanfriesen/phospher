// Picks templates to go with the music: ones you tied to a song, playlist or album, and Auto show, which
// moves through your starred templates on drops, big beats and new songs.

import { STARTERS, templates } from './settings.js';

const PINS = 'phosphor.pins.v1', STARS = 'phosphor.stars.v1', BASE = 'phosphor.showBase.v1';
const DEFAULT_STARS = ['s:thedrop', 's:shockwave', 's:kaleido', 's:corona', 's:hyperspace', 's:bassknots'];

/** 's:<starter id>' or 't:<your template's name>' -> { name, values }, or null if it is gone. */
export function resolveRef(ref) {
  if (typeof ref !== 'string') return null;
  const id = ref.slice(2);
  return (ref.startsWith('s:') ? STARTERS.find((s) => s.id === id) : templates().find((t) => t.name === id)) || null;
}

export class Show {
  /** `apply(template, why)` puts a template on screen; `snapshot()` returns the setup that is there now. */
  constructor({ store = globalThis.localStorage, apply, snapshot, random = Math.random }) {
    Object.assign(this, { store, apply, snapshot, random });
    this.pins = this.read(PINS, {});
    this.stars = this.read(STARS, DEFAULT_STARS);
    this.base = this.read(BASE, null); // your own setup, to go back to
    this.pinned = null; // the pin in charge right now
    this.on = false;
    this.since = 0;
    this.current = null;
  }

  read(key, fallback) {
    try {
      const v = JSON.parse(this.store.getItem(key));
      return v && Array.isArray(v) === Array.isArray(fallback) && typeof v === 'object' ? v : fallback;
    } catch {
      return fallback;
    }
  }
  write(key, v) {
    if (v == null) this.store.removeItem(key);
    else this.store.setItem(key, JSON.stringify(v));
  }

  /** Stars and pins were changed from outside (your account). */
  reload() {
    this.pins = this.read(PINS, {});
    this.stars = this.read(STARS, DEFAULT_STARS);
  }

  // ---- what goes with what
  setPin(uri, ref, name, kind) {
    delete this.pins[uri];
    if (ref) this.pins[uri] = { ref, name: String(name || '').slice(0, 80), kind };
    const keys = Object.keys(this.pins);
    for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete this.pins[k];
    this.write(PINS, this.pins);
  }
  starred = (ref) => this.stars.includes(ref);
  star(ref) {
    this.stars = this.starred(ref) ? this.stars.filter((r) => r !== ref) : [...this.stars, ref];
    this.write(STARS, this.stars);
  }
  /** A template was renamed: keep its star and its songs. */
  renamed(from, to) {
    this.stars = [...new Set(this.stars.map((r) => (r === from ? to : r)))];
    for (const p of Object.values(this.pins)) if (p.ref === from) p.ref = to;
    this.write(STARS, this.stars);
    this.write(PINS, this.pins);
  }

  // ---- running
  hold() {
    if (this.base) return;
    this.base = this.snapshot();
    this.write(BASE, this.base);
  }
  restore() {
    if (!this.base) return;
    const values = this.base;
    this.base = null;
    this.write(BASE, null);
    this.current = null;
    this.apply({ name: '', values }, 'back');
  }

  /** Song or playlist changed (or a pin did): a pin wins over Auto show, and a song's over its playlist's. */
  music(trackUri, contextUri, now) {
    const pin = [this.pins[trackUri], this.pins[contextUri]].find((p) => p && resolveRef(p.ref));
    if (pin) {
      if (this.pinned === pin.ref && this.base) return;
      this.hold();
      this.pinned = pin.ref;
      this.apply(resolveRef(pin.ref), 'pin');
    } else if (this.pinned || (this.base && !this.on)) { // a base without a pin: the page was reloaded during one
      this.pinned = null;
      if (this.on) this.next(now);
      else this.restore();
    } else if (this.on && trackUri && this.track && trackUri !== this.track && now - this.since > 5) this.next(now);
    this.track = trackUri;
  }

  start(now) {
    if (this.on) return;
    this.on = true;
    this.hold();
    if (!this.pinned) this.next(now);
  }
  stop() {
    if (!this.on) return;
    this.on = false;
    if (!this.pinned) this.restore();
  }
  /** You picked something yourself: leave it up for a full turn. */
  touch(now) {
    this.since = now;
  }

  next(now) {
    this.since = now;
    const all = this.stars.filter(resolveRef), rest = all.filter((r) => r !== this.current);
    if (!rest.length) {
      if (all[0] && !this.current) this.apply(resolveRef((this.current = all[0])), 'show');
      return;
    }
    this.current = rest[Math.floor(this.random() * rest.length)];
    this.apply(resolveRef(this.current), 'show');
  }

  /** Every frame. Waits for a musical moment: a drop soon, a big hit once it is time, or anything if nothing comes. */
  tick(now, every, { fired, hit, playing }) {
    if (!this.on || this.pinned || !playing) return;
    const age = now - this.since;
    if ((fired && age > every * 0.3) || (hit > 0.55 && age > every) || age > every * 1.5) this.next(now);
  }
}
