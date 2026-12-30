// Library panel: playlists, liked songs, recently played, the queue, search, album and playlist pages.
//
// Every page is a "view" with its own scroll area. Opening a playlist stacks a view on top of the
// one below, so Back returns to exactly where you were without loading anything again.

import { api, explain } from './api.js';
import { normTrack, pickThumb, pickArt } from './player.js';
import { h, fmtTime, debounce, toast } from './util.js';
import { icon } from './icons.js';

const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const dots = (...parts) => parts.filter(Boolean).join(' · ');
const fold = (s) => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Every word of the query appears somewhere in the text; accents and case don't matter. */
export const matches = (text, query) => fold(query).split(/\s+/).every((w) => fold(text).includes(w));

const FIND_LIMIT = 2000; // songs that "find" will load from one list
const TABS = [
  ['playlists', 'Playlists'],
  ['liked', 'Liked'],
  ['recent', 'Recent'],
  ['queue', 'Queue'],
];

/** A small Lissajous figure, different for each name: stands in for missing cover art. */
function figure(name) {
  let n = 7;
  for (const c of name || '') n = (n * 31 + c.charCodeAt(0)) >>> 0;
  const [a, b] = [[1, 2], [2, 3], [3, 4], [3, 2], [1, 3], [4, 5]][n % 6];
  const phase = 0.4 + ((n >> 4) % 10) * 0.11;
  let d = '';
  for (let i = 0; i <= 160; i++) {
    const t = (i / 160) * Math.PI * 2;
    d += `${i ? 'L' : 'M'}${(20 + 12 * Math.sin(a * t + phase)).toFixed(1)} ${(20 + 12 * Math.sin(b * t)).toFixed(1)}`;
  }
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

/** Cover art, shown as a phosphor picture until the row is pointed at or playing. */
function art(src, name, cls = '') {
  if (src === 'liked') return h('span', { class: `art drawn ${cls}` }, icon('heart'));
  if (!src) return h('span', { class: `art drawn ${cls}` }, figure(name));
  return h('span', { class: `art ${cls}` }, h('img', { src, alt: '', loading: 'lazy', draggable: 'false' }));
}

const loadingRow = () => h('div', { class: 'lib-load', role: 'status', 'aria-label': 'Loading' }, h('i'));
const heading = (text) => h('h3', { class: 'fp-h lib-h', text });

export class Library {
  constructor(root, player, me, { onLogout } = {}) {
    this.root = root;
    this.player = player;
    this.me = me;
    this.onLogout = onLogout;
    this.tab = 'playlists';
    this.kept = new Map(); // tab views kept loaded between visits
    this.stack = []; // views from the tab (or search) up to the open page
    this.playlists = []; // loaded so far, for instant matches while searching
    this.searchType = 'all';
    this.build();
    player.addEventListener('state', () => this.sync());
    player.addEventListener('track', () => {
      this.clearPending();
      if (this.view?.name === 'queue') this.setTab('queue');
    });
  }

  get view() {
    return this.stack[this.stack.length - 1];
  }

  build() {
    const name = this.me?.display_name || 'Spotify';
    const avatar = pickThumb(this.me?.images);
    const plan = { premium: 'Spotify Premium', free: 'Spotify Free' }[this.me?.product] || 'Spotify';

    this.search = h('input', { type: 'text', placeholder: 'Search songs, albums, playlists', 'aria-label': 'Search Spotify', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' });
    this.clear = h('button', { class: 'search-x', title: 'Clear search', 'aria-label': 'Clear search', hidden: true, onclick: () => this.clearSearch(true) }, icon('close'));
    const typed = debounce(() => this.onSearch(), 280);
    this.search.addEventListener('input', () => {
      this.clear.hidden = !this.search.value;
      this.search.value.trim() ? typed() : this.clearSearch();
    });

    const menu = h('div', { class: 'popover acct-pop', hidden: true },
      h('div', { class: 'acct-name', text: name }),
      h('div', { class: 'acct-plan', text: plan }),
      h('button', { class: 'pop-row', onclick: () => this.onLogout?.() }, icon('logout'), 'Log out'));
    const acct = h('button', { class: 'acct', title: `${name}: account`, 'aria-label': 'Account', 'aria-expanded': 'false' }, avatar ? h('img', { src: avatar, alt: '' }) : name[0]);
    const showMenu = (on) => {
      menu.hidden = !on;
      acct.setAttribute('aria-expanded', String(on));
    };
    acct.addEventListener('click', () => showMenu(menu.hidden));
    const acctBox = h('div', { class: 'acct-wrap' }, acct, menu);
    document.addEventListener('click', (e) => !acctBox.contains(e.target) && showMenu(false));
    acctBox.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || menu.hidden) return;
      e.stopPropagation();
      showMenu(false);
      acct.focus();
    });

    this.tabs = h('div', { class: 'fp-tabs lib-tabs', role: 'tablist', 'aria-label': 'Library' },
      ...TABS.map(([id, text]) => h('button', { role: 'tab', 'data-tab': id, text, onclick: () => this.pickTab(id) })));
    this.views = h('div', { class: 'lib-views' });
    this.root.classList.add('lib');
    this.root.replaceChildren(
      h('div', { class: 'lib-head' }, h('label', { class: 'search' }, icon('search'), this.search, this.clear, h('kbd', { text: '/' })), acctBox),
      this.tabs,
      this.views
    );
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    this.setTab('playlists');
  }

  // ---- views and navigation ---------------------------------------------

  /** A new page. `rows` maps a track or context URI to its rows, so the playing one can be lit. */
  makeView(name) {
    const el = h('div', { class: 'lib-scroll' });
    return { name, el, rows: new Map(), observers: [], top: 0, dead: false };
  }

  drop(v) {
    if ([...this.kept.values()].includes(v)) return v.el.remove();
    v.dead = true;
    v.observers.forEach((o) => o.disconnect());
    v.el.remove();
  }

  /** Show a view as the only one (a tab or search), or on top of the current one. */
  show(v, { onTop = false } = {}) {
    if (this.view) this.view.top = this.view.el.scrollTop;
    if (onTop) this.view.el.hidden = true;
    else {
      for (const old of this.stack) if (old !== v) this.drop(old);
      this.stack = [];
    }
    this.stack.push(v);
    v.el.hidden = false;
    if (!v.el.isConnected) this.views.append(v.el);
    v.el.scrollTop = v.top;
    for (const b of this.tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === this.stack[0].name));
    this.sync();
    return v;
  }

  back() {
    if (this.stack.length < 2) return;
    this.drop(this.stack.pop());
    const v = this.view;
    v.el.hidden = false;
    v.el.scrollTop = v.top;
    this.sync();
    v.opener?.focus({ preventScroll: true });
  }

  /** Open a page above the current one, remembering what to focus on the way back. */
  open(fill, ...args) {
    if (this.view) this.view.opener = document.activeElement;
    const v = this.show(this.makeView('page'), { onTop: true });
    fill.call(this, v, ...args);
    v.el.querySelector('.lib-back')?.focus({ preventScroll: true });
  }

  /** A click on a tab. On the tab you are already looking at, it loads the list again. */
  pickTab(id) {
    if (this.stack.length === 1 && this.view.name === id) this.forget(id);
    this.clearSearch(false, false);
    this.setTab(id);
  }

  forget(id) {
    const v = this.kept.get(id);
    this.kept.delete(id);
    if (v) this.drop(v);
    if (id === 'playlists') this.playlists = [];
  }

  setTab(id) {
    this.tab = id;
    const kept = this.kept.get(id);
    if (kept) return this.show(kept);
    const v = this.makeView(id);
    if (id === 'playlists' || id === 'liked') this.kept.set(id, v); // Recent and Queue go stale, so they reload
    this.show(v);
    ({ playlists: this.showPlaylists, liked: this.showLiked, recent: this.showRecent, queue: this.showQueue })[id].call(this, v);
  }

  onKey(e) {
    const t = e.target;
    const inBox = t.matches('input');
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const used = () => (e.preventDefault(), e.stopPropagation());
    if (e.key === 'Escape') {
      if (t === this.search && this.search.value) return used(), this.clearSearch(true);
      if (inBox && t.value) return used(), (t.value = ''), void t.dispatchEvent(new Event('input'));
      if (inBox) return used(), t.blur();
      if (this.stack.length > 1) return used(), this.back();
      return;
    }
    if (e.key === 'Enter' && t === this.search) return used(), this.playTop();
    if (e.shiftKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const list = [...this.view.el.querySelectorAll('.row:not([hidden]) > .row-main')];
      const at = list.indexOf(t.closest('.row')?.querySelector('.row-main'));
      if (at < 0 && (e.key === 'ArrowUp' || !(inBox || t.closest('.lib-tabs, .lib-bar, .hero')))) return;
      used();
      if (at === 0 && e.key === 'ArrowUp') return this.search.focus();
      const next = list[at + (e.key === 'ArrowDown' ? 1 : -1)];
      next?.focus({ preventScroll: true });
      next?.scrollIntoView({ block: 'nearest' });
    } else if (!inBox && (e.key === 'q' || e.key === 'Q')) {
      const add = t.closest('.row')?.querySelector('.row-queue');
      if (add) used(), add.click();
    } else if (!inBox && e.key === 'Backspace' && this.stack.length > 1) {
      used();
      this.back();
    }
  }

  // ---- what is playing ----------------------------------------------------

  /** Light the rows of the song and playlist that are playing. */
  sync() {
    const v = this.view;
    if (!v) return;
    const s = this.player.state;
    const now = new Set([s.track?.uri, s.contextUri].filter(Boolean));
    this.root.classList.toggle('paused', s.paused);
    for (const [uri, rows] of v.rows)
      for (const row of rows) {
        const on = now.has(uri);
        if (row.classList.contains('playing') !== on) row.classList.toggle('playing', on);
      }
  }

  /** Show that a press was heard while Spotify gets going. */
  pending(row) {
    this.clearPending();
    row?.classList.add('pending');
    this.pendingTimer = setTimeout(() => this.clearPending(), 5000);
  }

  clearPending() {
    clearTimeout(this.pendingTimer);
    for (const el of this.root.querySelectorAll('.pending')) el.classList.remove('pending');
  }

  /** Play, or pause / resume if it is what's already playing. */
  async playOr(uri, row, start) {
    const s = this.player.state;
    if (uri && (uri === s.track?.uri || uri === s.contextUri)) return this.player.togglePlay();
    this.pending(row);
    if ((await start()) === false) this.clearPending();
  }

  async enqueue(t, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    const ok = await this.player.queue(t.uri);
    btn.disabled = false;
    if (!ok) return;
    toast(`Queued “${t.name}”`, { timeout: 2000 });
    btn.replaceChildren(icon('check'));
    btn.classList.add('done');
    setTimeout(() => {
      btn.replaceChildren(icon('queue'));
      btn.classList.remove('done');
    }, 1600);
    if (this.view.name === 'queue') this.setTab('queue');
  }

  // ---- shared pieces ------------------------------------------------------

  note(text, kind = '') {
    return h('div', { class: `lib-note ${kind}`, text });
  }

  failed(v, e, retry) {
    if (v.dead) return;
    v.el.append(h('div', { class: 'lib-note err' }, explain(e), retry && h('button', { class: 'btn ghost sm', text: 'Try again', onclick: retry })));
  }

  track(v, uri, row) {
    if (!v.rows.has(uri)) v.rows.set(uri, []);
    v.rows.get(uri).push(row);
    return row;
  }

  /** A playlist or album: click opens it, the round button plays it. */
  coverRow(v, { title, sub, img, uri, onOpen }) {
    const row = h('div', { class: 'row' },
      h('button', { class: 'row-main', onclick: onOpen },
        art(img, title),
        h('span', { class: 'meta' }, h('span', { class: 't', text: title }), h('span', { class: 'a', text: sub }))),
      uri && h('span', { class: 'row-acts' },
        h('button', { class: 'row-play', title: `Play ${title}`, 'aria-label': `Play ${title}`, onclick: () => this.playOr(uri, row, () => this.player.play({ context: uri })) }, icon('play'), icon('pause'))));
    return uri ? this.track(v, uri, row) : row;
  }

  /** A song: click plays it, or pauses it if it is playing. */
  trackRow(v, t, i, start, { showArt = true, toAlbum = true, queue = true } = {}) {
    const row = h('div', { class: 'row song' },
      h('button', { class: 'row-main', title: t.name, onclick: () => this.playOr(t.uri, row, start) },
        h('span', { class: 'idx' }, h('span', { class: 'n', text: String(i + 1) }), h('span', { class: 'eq' }, h('i'), h('i'), h('i')), icon('play'), icon('pause')),
        showArt && art(t.thumb, t.name),
        h('span', { class: 'meta' }, h('span', { class: 't', text: t.name }), h('span', { class: 'a', text: t.artists })),
        h('span', { class: 'dur', text: fmtTime(t.duration) })),
      h('span', { class: 'row-acts' },
        toAlbum && t.albumRef && h('button', { title: `Open album: ${t.album}`, 'aria-label': `Open album ${t.album}`, onclick: () => this.open(this.showAlbum, t.albumRef) }, icon('disc')),
        queue && h('button', { class: 'row-queue', title: 'Add to queue (Q)', 'aria-label': `Add ${t.name} to the queue`, onclick: (e) => this.enqueue(t, e.currentTarget) }, icon('queue'))));
    return this.track(v, t.uri, row);
  }

  /**
   * A list that follows Spotify's paging links as it scrolls into view.
   * read(page) returns { items, next }; render(item) returns a row. all(n) loads up to n items now.
   */
  pager(v, list, first, read, render, preload = null) {
    let next = first, busy = null, count = 0;
    const end = loadingRow();
    list.append(end);
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && load(), { root: v.el, rootMargin: '600px' });
    const near = () => v.el.isConnected && !v.el.hidden && end.getBoundingClientRect().top < v.el.getBoundingClientRect().bottom + 600;
    const fetchPage = async () => {
      try {
        const page = preload ?? (await api(next));
        preload = null;
        if (v.dead) return;
        const got = read(page);
        for (const it of got.items) list.insertBefore(render(it), end);
        count += got.items.length;
        next = got.next || null;
        this.sync();
      } catch (e) {
        if (v.dead) return;
        const again = h('div', { class: 'lib-note err' }, explain(e), h('button', { class: 'btn ghost sm', text: 'Try again', onclick: () => {
          again.remove();
          end.hidden = false;
          pager.error = false;
          load();
        } }));
        pager.error = true;
        end.hidden = true;
        list.insertBefore(again, end);
      }
      if (!next) {
        io.disconnect();
        end.remove();
      }
    };
    const load = () => {
      if (!next || v.dead || pager.error) return Promise.resolve();
      busy ??= fetchPage().finally(() => {
        busy = null;
        if (next && !pager.error && near()) load();
      });
      return busy;
    };
    const pager = {
      error: false,
      load,
      get done() { return !next; },
      async all(limit = FIND_LIMIT, wanted = () => true) {
        while (next && count < limit && !v.dead && !pager.error && wanted()) await load();
      },
    };
    v.observers.push(io);
    io.observe(end);
    pager.first = load();
    return pager;
  }

  /** The strip at the top of a page: Back, and a box that narrows a long list as you type. */
  bar(v, { back = true, find = '' } = {}) {
    const bar = h('div', { class: 'lib-bar' }, back && h('button', { class: 'lib-back', title: 'Back (Esc)', onclick: () => this.back() }, icon('back'), 'Back'));
    const status = h('div', { class: 'lib-note', hidden: true, role: 'status' });
    let q = '';
    const items = [];
    const count = () => {
      const n = items.filter((x) => !x.row.hidden).length;
      const loading = q && f.pager && !f.pager.done && !f.pager.error && items.length < FIND_LIMIT;
      const partial = f.pager && !f.pager.done ? ` in the first ${items.length.toLocaleString()} songs` : '';
      status.hidden = !q || (n > 0 && !loading && !partial);
      status.textContent = loading ? `Searching… ${items.length.toLocaleString()} songs so far` : n ? `${n} ${n === 1 ? 'match' : 'matches'}${partial}` : `Nothing matches “${q}”${partial}.`;
    };
    const f = {
      bar, status, pager: null,
      /** Register a row so typing can hide it. */
      add(row, text) {
        items.push({ row, text });
        row.hidden = !!q && !matches(text, q);
        if (q) count();
        return row;
      },
    };
    if (find) {
      const box = h('input', { type: 'text', placeholder: find, 'aria-label': find, autocomplete: 'off', spellcheck: 'false' });
      box.addEventListener('input', debounce(async () => {
        const mine = (q = box.value.trim());
        for (const it of items) it.row.hidden = !!q && !matches(it.text, q);
        count();
        if (!q) return;
        await f.pager?.all(FIND_LIMIT, () => q === mine);
        if (q === mine) count();
      }, 120));
      bar.append(h('label', { class: 'find' }, icon('search'), box));
    }
    return f;
  }

  hero({ title, sub, img, kind, uri, onPlay, onShuffle }) {
    const subEl = h('div', { class: 'hero-sub', text: sub });
    const el = h('div', { class: 'hero' },
      art(img, title, 'big'),
      h('div', { class: 'hero-meta' },
        h('div', { class: 'eyebrow', text: kind }),
        h('h2', { text: title, title }),
        subEl,
        h('div', { class: 'hero-actions' },
          h('button', { class: 'btn primary sm', onclick: () => (uri ? this.playOr(uri, null, onPlay) : onPlay()) }, icon('play'), icon('pause'), h('span', { class: 'when-idle', text: 'Play' }), h('span', { class: 'when-on', text: 'Pause' }), h('span', { class: 'when-paused', text: 'Resume' })),
          onShuffle && h('button', { class: 'btn ghost sm', onclick: onShuffle }, icon('shuffle'), 'Shuffle'))));
    return { el, setSub: (t) => (subEl.textContent = t) };
  }

  // ---- pages --------------------------------------------------------------

  playlistRow(v, pl) {
    const total = pl.tracks?.total ?? pl.items?.total;
    return this.coverRow(v, {
      title: pl.name,
      sub: dots(total != null && plural(total, 'song'), pl.owner?.display_name),
      img: pickThumb(pl.images),
      uri: pl.uri,
      onOpen: () => this.open(this.showPlaylist, pl),
    });
  }

  albumRow(v, al) {
    return this.coverRow(v, {
      title: al.name,
      sub: dots((al.artists || []).map((a) => a.name).join(', '), al.release_date?.slice(0, 4)),
      img: pickThumb(al.images),
      uri: al.uri,
      onOpen: () => this.open(this.showAlbum, al),
    });
  }

  showPlaylists(v) {
    const list = h('div', { class: 'rows' });
    v.el.append(list);
    this.playlistPager = this.pager(v, list, '/me/playlists?limit=50',
      (p) => ({ items: (p?.items || []).filter(Boolean), next: p?.next }),
      (pl) => (this.playlists.push(pl), this.playlistRow(v, pl)));
    this.playlistPager.first.then(() => {
      if (!v.dead && this.playlistPager.done && !this.playlists.length) v.el.append(this.note('No playlists yet. Search for something to play.'));
    });
  }

  showLiked(v) {
    const tracks = [];
    const list = h('div', { class: 'rows' });
    const playFrom = (i) => this.player.play({ uris: tracks.slice(i, i + 100).map((t) => t.uri) });
    const find = this.bar(v, { back: false, find: 'Find in liked songs' });
    const hero = this.hero({
      title: 'Liked Songs',
      sub: '',
      img: 'liked',
      kind: 'Collection',
      onPlay: () => tracks.length && playFrom(0),
      onShuffle: () => {
        const pick = tracks.slice();
        for (let i = pick.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [pick[i], pick[j]] = [pick[j], pick[i]];
        }
        if (pick.length) this.player.play({ uris: pick.slice(0, 100).map((t) => t.uri) });
      },
    });
    v.el.append(hero.el, find.bar, find.status, list);
    find.pager = this.pager(v, list, '/me/tracks?limit=50',
      (p) => {
        if (p?.total != null) hero.setSub(plural(p.total, 'song'));
        return { items: (p?.items || []).map((it) => normTrack(it.track)).filter(Boolean), next: p?.next };
      },
      (t) => {
        const i = tracks.push(t) - 1;
        return find.add(this.trackRow(v, t, i, () => playFrom(i)), `${t.name} ${t.artists} ${t.album}`);
      });
  }

  async showRecent(v) {
    const wait = loadingRow();
    v.el.append(wait);
    try {
      const d = await api('/me/player/recently-played', { query: { limit: 50 } });
      if (v.dead) return;
      const seen = new Set();
      const tracks = (d?.items || []).map((it) => normTrack(it.track)).filter((t) => t && !seen.has(t.uri) && seen.add(t.uri));
      v.el.append(tracks.length
        ? h('div', { class: 'rows' }, ...tracks.map((t, i) => this.trackRow(v, t, i, () => this.player.play({ uris: tracks.slice(i).map((x) => x.uri) }))))
        : this.note('Songs you play will show up here.'));
      this.sync();
    } catch (e) {
      this.failed(v, e, () => this.setTab('recent'));
    } finally {
      wait.remove();
    }
  }

  async showQueue(v) {
    const wait = loadingRow();
    v.el.append(wait);
    try {
      const d = await api('/me/player/queue');
      if (v.dead) return;
      const now = normTrack(d?.currently_playing);
      const next = (d?.queue || []).map((t) => normTrack(t)).filter(Boolean);
      if (!now && !next.length) return v.el.append(this.note('Nothing is queued. Play something, then add songs with the queue button on any row, or press Q.'));
      if (now) v.el.append(heading('Now playing'), h('div', { class: 'rows' }, this.trackRow(v, now, 0, () => this.player.togglePlay(), { queue: false })));
      if (next.length) v.el.append(heading('Next up'), h('div', { class: 'rows' }, ...next.map((t, i) => this.trackRow(v, t, i, () => this.player.skip(i + 1), { queue: false }))));
      this.sync();
    } catch (e) {
      this.failed(v, e, () => this.setTab('queue'));
    } finally {
      wait.remove();
    }
  }

  async showPlaylist(v, pl) {
    const total = pl.tracks?.total ?? pl.items?.total;
    const find = this.bar(v, { find: 'Find in playlist' });
    const hero = this.hero({
      title: pl.name,
      sub: dots(total != null && plural(total, 'song'), pl.owner?.display_name),
      img: pickArt(pl.images),
      kind: 'Playlist',
      uri: pl.uri,
      onPlay: () => this.player.play({ context: pl.uri }),
      onShuffle: async () => {
        const ok = await this.player.play({ context: pl.uri, offsetPosition: Math.floor(Math.random() * (total || 1)) });
        if (ok) setTimeout(() => this.player.setShuffle(true), 600);
      },
    });
    this.track(v, pl.uri, hero.el);
    const list = h('div', { class: 'rows' });
    const wait = loadingRow();
    v.el.append(find.bar, hero.el, find.status, list, wait);
    this.sync();

    // Spotify renamed playlist /tracks to /items; try the new path first.
    let first = `/playlists/${pl.id}/items?limit=50`;
    let preload = null;
    try {
      preload = await api(first);
    } catch (e) {
      if (v.dead) return;
      if (e.status === 404) first = `/playlists/${pl.id}/tracks?limit=50`;
      else if (e.status === 403) return v.el.append(this.note('Spotify only lists the songs of playlists you own or collaborate on. Press Play to play this one anyway.'));
      else return this.failed(v, e, () => (this.back(), this.open(this.showPlaylist, pl)));
    } finally {
      wait.remove();
    }
    if (v.dead) return;
    let idx = 0;
    find.pager = this.pager(v, list, first,
      (p) => ({ items: (p?.items || []).map((it) => it.track || it.item).filter((t) => t && t.uri && !t.is_local).map((t) => normTrack(t)), next: p?.next }),
      (t) => find.add(this.trackRow(v, t, idx++, () => this.player.play({ context: pl.uri, offsetUri: t.uri })), `${t.name} ${t.artists} ${t.album}`),
      preload);
    find.pager.first.then(() => {
      if (!v.dead && find.pager.done && !idx) list.append(this.note('This playlist is empty.'));
    });
  }

  showAlbum(v, al) {
    const hero = this.hero({
      title: al.name,
      sub: dots((al.artists || []).map((a) => a.name).join(', '), al.release_date?.slice(0, 4)),
      img: pickArt(al.images),
      kind: al.album_type === 'single' ? 'Single' : 'Album',
      uri: al.uri,
      onPlay: () => this.player.play({ context: al.uri }),
    });
    this.track(v, al.uri, hero.el);
    const list = h('div', { class: 'rows' });
    v.el.append(this.bar(v).bar, hero.el, list);
    this.sync();
    let idx = 0;
    this.pager(v, list, `/albums/${al.id}/tracks?limit=50`,
      (p) => ({ items: (p?.items || []).map((t) => normTrack(t, al.images)).filter(Boolean), next: p?.next }),
      (t) => this.trackRow(v, t, idx++, () => this.player.play({ context: al.uri, offsetUri: t.uri }), { showArt: false, toAlbum: false }));
  }

  // ---- search ---------------------------------------------------------------

  clearSearch(focus = false, restore = true) {
    this.search.value = '';
    this.clear.hidden = true;
    if (restore && this.stack[0]?.name === 'search') this.setTab(this.tab);
    if (focus) this.search.focus();
  }

  /** Enter in the search box: play the first song, as soon as the results for what's typed are in. */
  async playTop() {
    const q = this.search.value.trim();
    if (!q) return;
    if (this.stack[0]?.name !== 'search' || this.stack[0].q !== q) this.onSearch();
    const v = this.stack[0];
    await v.ready;
    if (!v.dead && this.search.value.trim() === q) v.el.querySelector('.row.song > .row-main')?.click();
  }

  onSearch() {
    const q = this.search.value.trim();
    if (!q) return;
    if (this.stack.length === 1 && this.view.name === 'search' && this.view.q === q && this.view.type === this.searchType) return;
    const v = this.makeView('search');
    v.q = q;
    v.type = this.searchType;
    this.show(v);
    v.ready = this.fillSearch(v, q);
  }

  async fillSearch(v, q) {
    const types = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Show' },
      ...[['all', 'All'], ['track', 'Songs'], ['album', 'Albums'], ['playlist', 'Playlists']].map(([id, text]) =>
        h('button', { role: 'radio', 'aria-checked': String(id === v.type), text, onclick: () => this.setSearchType(id) })));
    v.el.append(h('div', { class: 'lib-bar' }, types));

    if (v.type !== 'all') {
      const list = h('div', { class: 'rows' });
      v.el.append(list);
      const songs = [];
      const render = {
        track: (t) => {
          const i = songs.push(normTrack(t)) - 1;
          return this.trackRow(v, songs[i], i, () => this.player.play({ uris: songs.slice(i, i + 100).map((x) => x.uri) }));
        },
        album: (al) => this.albumRow(v, al),
        playlist: (pl) => this.playlistRow(v, pl),
      }[v.type];
      const pager = this.pager(v, list, `/search?${new URLSearchParams({ q, type: v.type, limit: 10 })}`,
        (p) => ({ items: (p?.[`${v.type}s`]?.items || []).filter(Boolean), next: p?.[`${v.type}s`]?.next }), render);
      await pager.first;
      if (!v.dead && pager.done && !v.rows.size) v.el.append(this.note(`No results for “${q}”.`));
      return;
    }

    // Your own playlists match at once; Spotify's results follow underneath.
    const mine = h('div');
    const found = h('div');
    const wait = loadingRow();
    v.el.append(mine, found, wait);
    const showMine = () => {
      const hits = this.playlists.filter((pl) => matches(pl.name, q)).slice(0, 4);
      if (!v.dead) mine.replaceChildren(...(hits.length ? [heading('Your playlists'), h('div', { class: 'rows' }, ...hits.map((pl) => this.playlistRow(v, pl)))] : []));
      return hits;
    };
    showMine();
    if (this.playlistPager && !this.playlistPager.done) this.playlistPager.all(500, () => !v.dead).then(() => (showMine(), this.sync()));
    try {
      const d = await api('/search', { query: { q, type: 'track,album,playlist', limit: 10 } });
      if (v.dead) return;
      const tracks = (d?.tracks?.items || []).filter(Boolean).map((t) => normTrack(t));
      const albums = (d?.albums?.items || []).filter(Boolean);
      const own = new Set(this.playlists.map((pl) => pl.uri));
      const lists = (d?.playlists?.items || []).filter((pl) => pl && !own.has(pl.uri));
      const section = (title, type, rows, cap) => rows.length && found.append(
        h('div', { class: 'lib-sec' }, heading(title), rows.length > cap && h('button', { class: 'more', text: 'See all', 'aria-label': `See all ${title.toLowerCase()}`, onclick: () => this.setSearchType(type) })),
        h('div', { class: 'rows' }, ...rows.slice(0, cap).map((r) => r())));
      section('Songs', 'track', tracks.map((t, i) => () => this.trackRow(v, t, i, () => this.player.play({ uris: tracks.slice(i).map((x) => x.uri) }))), 5);
      section('Albums', 'album', albums.map((al) => () => this.albumRow(v, al)), 4);
      section('Playlists', 'playlist', lists.map((pl) => () => this.playlistRow(v, pl)), 4);
      if (!found.childElementCount && !mine.childElementCount) found.append(this.note(`No results for “${q}”. Check the spelling, or try the artist’s name.`));
      this.sync();
    } catch (e) {
      this.failed(v, e, () => {
        v.q = null;
        this.onSearch();
      });
    } finally {
      wait.remove();
    }
  }

  setSearchType(type) {
    this.searchType = type;
    this.onSearch();
  }
}
