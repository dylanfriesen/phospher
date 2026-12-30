// Time-synced lyrics from LRCLIB (lrclib.net), a free community database. Each song is looked up once and
// remembered, found or not. Nothing is requested unless lyrics are switched on.

const KEY = 'phosphor.lyrics.v1';
const KEEP = 80;
const RETRY_MISSING = 7 * 864e5; // someone may have added a missing song after a week

/** LRC text -> [{ t: ms, text }], in order. Empty lines are kept: they mark a break in the singing. */
export function parseLrc(lrc) {
  const out = [];
  let offset = 0;
  for (const raw of String(lrc || '').split(/\r?\n/)) {
    const off = raw.match(/^\[offset:\s*([+-]?\d+)\]/i);
    if (off) {
      offset = Number(off[1]);
      continue;
    }
    const tags = raw.match(/^(\s*\[\d+:\d+(?:[.:]\d+)?\])+/);
    if (!tags) continue;
    const text = raw.slice(tags[0].length).replace(/<\d+:\d+(?:\.\d+)?>/g, '').replace(/\s+/g, ' ').trim();
    for (const m of tags[0].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) out.push({ t: (Number(m[1]) * 60 + Number(m[2]) + Number(`0.${m[3] || 0}`)) * 1000 - offset, text: /^[♪♫\s]*$/.test(text) ? '' : text });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Index of the line being sung at `ms`, or -1 before the first. */
export function lineAt(lines, ms) {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Song title without the parts lyric databases rarely carry: "- 2011 Remaster", "(feat. ...)". */
export const plainTitle = (s) =>
  s.replace(/\s*[([](feat|ft|with|featuring)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mono|stereo|live|mix)\b.*$/i, (m) => (/remix/i.test(m) ? m : ''))
    .trim() || s;

export class Lyrics {
  constructor({ store = globalThis.localStorage, fetcher = (...a) => fetch(...a), now = Date.now } = {}) {
    this.store = store;
    this.fetch = fetcher;
    this.now = now;
    this.uri = null;
    this.lines = null;
    this.state = 'idle'; // idle | loading | found | none | error
    this.waitUntil = 0;
    try {
      this.cache = new Map(JSON.parse(store.getItem(KEY) || '[]'));
    } catch {
      this.cache = new Map();
    }
  }

  remember(uri, lrc) {
    this.cache.delete(uri);
    this.cache.set(uri, { lrc, at: this.now() });
    while (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value);
    try {
      this.store.setItem(KEY, JSON.stringify([...this.cache]));
    } catch {} // storage full: it is only a cache
  }

  use(uri, lrc) {
    if (this.uri !== uri) return;
    const lines = parseLrc(lrc);
    this.lines = lines.some((l) => l.text) ? lines : null;
    this.state = this.lines ? 'found' : 'none';
  }

  /** Load the lyrics for a track from normTrack(). */
  async load(t) {
    if (t && t.uri === this.uri && this.state !== 'error') return;
    this.uri = t?.uri || null;
    this.lines = null;
    this.state = 'idle';
    if (!t?.uri?.startsWith('spotify:track:') || !t.name) return; // podcasts and local files
    const { uri } = t, hit = this.cache.get(uri);
    if (hit && (hit.lrc || this.now() - hit.at < RETRY_MISSING)) return this.use(uri, hit.lrc);
    if (this.now() < this.waitUntil) return void (this.state = 'error');
    this.state = 'loading';
    try {
      const lrc = await this.find(t);
      this.remember(uri, lrc);
      this.use(uri, lrc);
    } catch {
      if (this.uri === uri) this.state = 'error';
    }
  }

  async get(path, params) {
    const r = await this.fetch(`https://lrclib.net/api/${path}?${new URLSearchParams(params)}`, { referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000) });
    if (r.status === 404) return null;
    if (!r.ok) {
      this.waitUntil = this.now() + Math.max(30, Number(r.headers?.get?.('retry-after')) || 0) * 1000;
      throw new Error(`LRCLIB answered ${r.status}`);
    }
    return r.json();
  }

  async find(t) {
    const artist = t.artists.split(',')[0].trim(), secs = Math.round(t.duration / 1000);
    const exact = await this.get('get', { track_name: t.name, artist_name: artist, album_name: t.album || '', duration: secs });
    if (exact?.syncedLyrics) return exact.syncedLyrics;
    if (exact?.instrumental) return '';
    const list = (await this.get('search', { track_name: plainTitle(t.name), artist_name: artist })) || [];
    // Another recording has other timings, so only one of about the same length will do.
    const near = list.filter((x) => x.syncedLyrics && Math.abs(x.duration - secs) <= 3).sort((a, b) => Math.abs(a.duration - secs) - Math.abs(b.duration - secs));
    return near[0]?.syncedLyrics || '';
  }

  /** The line at `ms` and the one after it. Null when there is nothing to show. */
  at(ms) {
    if (!this.lines) return null;
    const i = lineAt(this.lines, ms), cur = this.lines[i], next = this.lines[i + 1];
    // A last line, or one before a long break, does not stay up for ever.
    const stale = cur && ms - cur.t > 9000 && (!next || next.t - ms > 1500);
    return { i, text: cur && !stale ? cur.text : '', next: next?.text || '' };
  }
}
