// Library panel: playlists, liked songs, recently played, search, album and playlist pages.

import { api, explain } from './api.js';
import { normTrack, pickThumb, pickArt } from './player.js';
import { h, fmtTime, debounce } from './util.js';
import { icon } from './icons.js';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export class Library {
  constructor(root, player, me, { onLogout } = {}) {
    this.root = root;
    this.player = player;
    this.me = me;
    this.onLogout = onLogout;
    this.tab = 'playlists';
    this.seq = 0;
    this.stack = [];
    this.observers = [];
    this.build();
  }

  build() {
    const avatar = pickThumb(this.me?.images);
    const plan = this.me?.product === 'premium' ? 'Premium' : this.me?.product === 'free' ? 'Free' : '';
    this.search = h('input', {
      type: 'search',
      placeholder: 'Search songs, albums, playlists',
      'aria-label': 'Search Spotify',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    this.search.addEventListener('input', debounce(() => this.onSearch(), 320));
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.search.value = '';
        this.onSearch();
        this.search.blur();
      }
    });
    this.tabs = h(
      'div',
      { class: 'lib-tabs', role: 'tablist' },
      h('button', { role: 'tab', 'data-tab': 'playlists', onclick: () => this.setTab('playlists') }, icon('playlist'), 'Playlists'),
      h('button', { role: 'tab', 'data-tab': 'recent', onclick: () => this.setTab('recent') }, icon('clock'), 'Recent')
    );
    this.scroll = h('div', { class: 'lib-scroll' });
    this.root.replaceChildren(
      h(
        'div',
        { class: 'lib-head' },
        h(
          'div',
          { class: 'lib-user' },
          avatar ? h('img', { class: 'avatar', src: avatar, alt: '' }) : h('span', { class: 'avatar blank', text: (this.me?.display_name || '?')[0] }),
          h(
            'div',
            { class: 'lib-user-meta' },
            h('div', { class: 'u-name', text: this.me?.display_name || 'Spotify' }),
            h('div', { class: 'u-sub', text: plan ? `Spotify ${plan}` : 'Spotify' })
          ),
          h('button', { class: 'icon-btn sm', title: 'Log out', 'aria-label': 'Log out', onclick: () => this.onLogout?.() }, icon('logout'))
        ),
        h('label', { class: 'search' }, icon('search'), this.search),
        this.tabs
      ),
      this.scroll
    );
    this.setTab('playlists');
  }

  // ---- navigation -------------------------------------------------------

  begin() {
    for (const o of this.observers) o.disconnect();
    this.observers = [];
    this.scroll.replaceChildren();
    this.scroll.scrollTop = 0;
    this.trackRows = new Map();
    return ++this.seq;
  }

  alive(seq) {
    return seq === this.seq;
  }

  setTab(tab) {
    this.tab = tab;
    this.stack = [];
    for (const b of this.tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    this.root.classList.remove('in-detail');
    if (this.search.value.trim()) return this.onSearch();
    if (tab === 'playlists') this.showPlaylists();
    else this.showRecent();
  }

  push(fn) {
    this.stack.push(fn);
    this.root.classList.add('in-detail');
    fn();
  }

  back() {
    this.stack.pop();
    const prev = this.stack[this.stack.length - 1];
    if (prev) prev();
    else this.setTab(this.tab);
  }

  // ---- shared pieces ----------------------------------------------------

  note(text, kind = '') {
    return h('div', { class: `lib-note ${kind}`, text });
  }

  failed(seq, e, where) {
    if (!this.alive(seq)) return;
    this.scroll.append(this.note(`${where}: ${explain(e)}`, 'err'));
  }

  /** Follow Spotify's paging `next` links as the list scrolls into view. */
  async paged(seq, container, first, mapPage, render, preload = null) {
    let next = first;
    let pending = preload;
    let loading = false;
    const sentinel = h('div', { class: 'sentinel' }, h('span', { class: 'spinner' }));
    container.append(sentinel);
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && load(), { root: this.scroll, rootMargin: '600px' });
    this.observers.push(io);
    const load = async () => {
      if (!next || loading || !this.alive(seq)) return;
      loading = true;
      try {
        const page = pending ?? (await api(next));
        pending = null;
        if (!this.alive(seq)) return;
        const { items, nextUrl } = mapPage(page);
        for (const it of items) container.insertBefore(render(it), sentinel);
        next = nextUrl || null;
      } catch (e) {
        next = null;
        container.insertBefore(this.note(explain(e), 'err'), sentinel);
      } finally {
        loading = false;
      }
      if (!next) {
        io.disconnect();
        sentinel.remove();
      } else if (sentinel.getBoundingClientRect().top < this.scroll.getBoundingClientRect().bottom + 600) {
        load();
      }
    };
    io.observe(sentinel);
    await load();
  }

  coverRow({ title, sub, img, onOpen, onPlay, liked }) {
    const row = h(
      'div',
      { class: 'pl-row', role: 'button', tabindex: '0', onclick: onOpen, onkeydown: (e) => e.key === 'Enter' && onOpen() },
      liked ? h('span', { class: 'cover liked' }, icon('heart')) : img ? h('img', { class: 'cover', src: img, alt: '', loading: 'lazy' }) : h('span', { class: 'cover blank' }, icon('playlist')),
      h('div', { class: 'meta' }, h('div', { class: 't', text: title }), h('div', { class: 'a', text: sub })),
      onPlay &&
        h(
          'button',
          {
            class: 'mini-play',
            title: 'Play',
            'aria-label': `Play ${title}`,
            onclick: (e) => {
              e.stopPropagation();
              onPlay();
            },
          },
          icon('play')
        )
    );
    return row;
  }

  trackRow(t, i, onPlay, { showArt = true } = {}) {
    const row = h(
      'div',
      { class: 'tr-row', role: 'button', tabindex: '0', onclick: onPlay, onkeydown: (e) => e.key === 'Enter' && onPlay() },
      h('span', { class: 'idx' }, h('span', { class: 'n', text: String(i + 1) }), h('span', { class: 'eq' }, h('i'), h('i'), h('i'))),
      showArt ? (t.thumb ? h('img', { class: 'thumb', src: t.thumb, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb blank' })) : null,
      h('div', { class: 'meta' }, h('div', { class: 't', text: t.name }), h('div', { class: 'a', text: t.artists })),
      h('span', { class: 'dur', text: fmtTime(t.duration) })
    );
    if (!this.trackRows.has(t.uri)) this.trackRows.set(t.uri, []);
    this.trackRows.get(t.uri).push(row);
    if (t.uri === this.player.state.track?.uri) row.classList.add('playing');
    return row;
  }

  markPlaying(uri) {
    for (const el of this.scroll.querySelectorAll('.tr-row.playing')) el.classList.remove('playing');
    for (const el of this.trackRows?.get(uri) || []) el.classList.add('playing');
  }

  detailHead({ title, sub, art, kind, onPlay, onShuffle }) {
    return h(
      'div',
      { class: 'detail-head' },
      h('button', { class: 'back', onclick: () => this.back() }, icon('back'), 'Back'),
      h(
        'div',
        { class: 'detail-hero' },
        art === 'liked' ? h('span', { class: 'hero-art liked' }, icon('heart')) : art ? h('img', { class: 'hero-art', src: art, alt: '' }) : h('span', { class: 'hero-art blank' }, icon('playlist')),
        h(
          'div',
          { class: 'hero-meta' },
          h('div', { class: 'eyebrow', text: kind }),
          h('h2', { text: title }),
          h('div', { class: 'hero-sub', text: sub }),
          h(
            'div',
            { class: 'hero-actions' },
            h('button', { class: 'btn primary sm', onclick: onPlay }, icon('play'), 'Play'),
            onShuffle && h('button', { class: 'btn ghost sm', onclick: onShuffle }, icon('shuffle'), 'Shuffle')
          )
        )
      )
    );
  }

  // ---- views ------------------------------------------------------------

  async showPlaylists() {
    const seq = this.begin();
    const list = h('div', { class: 'pl-list' });
    list.append(
      this.coverRow({
        title: 'Liked Songs',
        sub: 'Your saved tracks',
        liked: true,
        onOpen: () => this.push(() => this.showLiked()),
      })
    );
    this.scroll.append(list);
    await this.paged(
      seq,
      list,
      '/me/playlists?limit=50',
      (p) => ({ items: (p?.items || []).filter(Boolean), nextUrl: p?.next }),
      (pl) => {
        const total = pl.tracks?.total ?? pl.items?.total;
        const owner = pl.owner?.display_name;
        return this.coverRow({
          title: pl.name,
          sub: [owner, total != null ? plural(total, 'song') : null].filter(Boolean).join(' · '),
          img: pickThumb(pl.images),
          onOpen: () => this.push(() => this.showPlaylist(pl)),
          onPlay: () => this.player.play({ context: pl.uri }),
        });
      }
    );
  }

  async showRecent() {
    const seq = this.begin();
    const list = h('div', { class: 'tr-list' });
    this.scroll.append(list);
    try {
      const d = await api('/me/player/recently-played', { query: { limit: 50 } });
      if (!this.alive(seq)) return;
      const seen = new Set();
      const tracks = [];
      for (const it of d?.items || []) {
        const t = normTrack(it.track);
        if (!t || seen.has(t.uri)) continue;
        seen.add(t.uri);
        tracks.push(t);
      }
      if (!tracks.length) list.append(this.note('Nothing played recently.'));
      tracks.forEach((t, i) =>
        list.append(this.trackRow(t, i, () => this.player.play({ uris: tracks.slice(i, i + 100).map((x) => x.uri) })))
      );
    } catch (e) {
      this.failed(seq, e, 'Recently played');
    }
  }

  async showLiked() {
    const seq = this.begin();
    const tracks = [];
    const list = h('div', { class: 'tr-list' });
    const playFrom = (i) => this.player.play({ uris: tracks.slice(i, i + 100).map((t) => t.uri) });
    const head = this.detailHead({
      title: 'Liked Songs',
      sub: this.me?.display_name || '',
      art: 'liked',
      kind: 'Collection',
      onPlay: () => tracks.length && playFrom(0),
      onShuffle: () => {
        if (!tracks.length) return;
        const pick = tracks.slice().sort(() => Math.random() - 0.5).slice(0, 100);
        this.player.play({ uris: pick.map((t) => t.uri) });
      },
    });
    this.scroll.append(head, list);
    await this.paged(
      seq,
      list,
      '/me/tracks?limit=50',
      (p) => {
        if (p?.total != null) head.querySelector('.hero-sub').textContent = `${this.me?.display_name || ''} · ${plural(p.total, 'song')}`;
        return { items: (p?.items || []).map((it) => normTrack(it.track)).filter(Boolean), nextUrl: p?.next };
      },
      (t) => {
        const i = tracks.push(t) - 1;
        return this.trackRow(t, i, () => playFrom(i));
      }
    );
  }

  async showPlaylist(pl) {
    const seq = this.begin();
    const total = pl.tracks?.total ?? pl.items?.total;
    const head = this.detailHead({
      title: pl.name,
      sub: [pl.owner?.display_name, total != null ? plural(total, 'song') : null].filter(Boolean).join(' · '),
      art: pickArt(pl.images),
      kind: 'Playlist',
      onPlay: () => this.player.play({ context: pl.uri }),
      onShuffle: async () => {
        const n = total || 1;
        const ok = await this.player.play({ context: pl.uri, offsetPosition: Math.floor(Math.random() * n) });
        if (ok) setTimeout(() => this.player.setShuffle(true), 600);
      },
    });
    const list = h('div', { class: 'tr-list' });
    this.scroll.append(head, list);

    // Spotify renamed playlist /tracks to /items; try the new path first.
    let first = `/playlists/${pl.id}/items?limit=50`;
    let preload = null;
    try {
      preload = await api(first);
    } catch (e) {
      if (e.status === 404) first = `/playlists/${pl.id}/tracks?limit=50`;
      else if (e.status === 403) {
        if (this.alive(seq))
          list.append(this.note('Spotify won’t list the songs in this playlist for this app (it only shares playlists you own or collaborate on). Press Play to play it anyway.'));
        return;
      } else {
        this.failed(seq, e, 'Playlist');
        return;
      }
    }
    if (!this.alive(seq)) return;
    let idx = 0;
    await this.paged(
      seq,
      list,
      first,
      (p) => ({
        items: (p?.items || [])
          .map((it) => it.track || it.item)
          .filter((t) => t && t.uri && !t.is_local)
          .map((t) => normTrack(t)),
        nextUrl: p?.next,
      }),
      (t) => {
        const i = idx++;
        return this.trackRow(t, i, () => this.player.play({ context: pl.uri, offsetUri: t.uri }));
      },
      preload
    );
  }

  async showAlbum(al) {
    const seq = this.begin();
    const list = h('div', { class: 'tr-list' });
    const head = this.detailHead({
      title: al.name,
      sub: [(al.artists || []).map((a) => a.name).join(', '), al.release_date?.slice(0, 4)].filter(Boolean).join(' · '),
      art: pickArt(al.images),
      kind: al.album_type === 'single' ? 'Single' : 'Album',
      onPlay: () => this.player.play({ context: al.uri }),
    });
    this.scroll.append(head, list);
    let idx = 0;
    await this.paged(
      seq,
      list,
      `/albums/${al.id}/tracks?limit=50`,
      (p) => ({ items: (p?.items || []).map((t) => normTrack(t, al.images)).filter(Boolean), nextUrl: p?.next }),
      (t) => {
        const i = idx++;
        return this.trackRow(t, i, () => this.player.play({ context: al.uri, offsetUri: t.uri }), { showArt: false });
      }
    );
  }

  async onSearch() {
    const q = this.search.value.trim();
    if (!q) {
      if (this.searching) {
        this.searching = false;
        this.setTab(this.tab);
      }
      return;
    }
    this.searching = true;
    this.stack = [];
    this.root.classList.remove('in-detail');
    const seq = this.begin();
    this.scroll.append(h('div', { class: 'sentinel' }, h('span', { class: 'spinner' })));
    try {
      const d = await api('/search', { query: { q, type: 'track,album,playlist', limit: 10 } });
      if (!this.alive(seq)) return;
      this.scroll.replaceChildren();
      const tracks = (d?.tracks?.items || []).filter(Boolean).map((t) => normTrack(t));
      const albums = (d?.albums?.items || []).filter(Boolean);
      const playlists = (d?.playlists?.items || []).filter(Boolean);
      if (!tracks.length && !albums.length && !playlists.length) {
        this.scroll.append(this.note(`No results for “${q}”.`));
        return;
      }
      if (tracks.length) {
        const list = h('div', { class: 'tr-list' });
        tracks.forEach((t, i) => list.append(this.trackRow(t, i, () => this.player.play({ uris: tracks.slice(i).map((x) => x.uri) }))));
        this.scroll.append(h('h3', { class: 'lib-section', text: 'Songs' }), list);
      }
      if (albums.length) {
        const list = h('div', { class: 'pl-list' });
        for (const al of albums)
          list.append(
            this.coverRow({
              title: al.name,
              sub: [(al.artists || []).map((a) => a.name).join(', '), al.release_date?.slice(0, 4)].filter(Boolean).join(' · '),
              img: pickThumb(al.images),
              onOpen: () => this.push(() => this.showAlbum(al)),
              onPlay: () => this.player.play({ context: al.uri }),
            })
          );
        this.scroll.append(h('h3', { class: 'lib-section', text: 'Albums' }), list);
      }
      if (playlists.length) {
        const list = h('div', { class: 'pl-list' });
        for (const pl of playlists)
          list.append(
            this.coverRow({
              title: pl.name,
              sub: pl.owner?.display_name || '',
              img: pickThumb(pl.images),
              onOpen: () => this.push(() => this.showPlaylist(pl)),
              onPlay: () => this.player.play({ context: pl.uri }),
            })
          );
        this.scroll.append(h('h3', { class: 'lib-section', text: 'Playlists' }), list);
      }
    } catch (e) {
      if (!this.alive(seq)) return;
      this.scroll.replaceChildren(this.note(`Search: ${explain(e)}`, 'err'));
    }
  }
}

