// Phosphor: wires the renderer, signal sources, Spotify and the UI together.

import { settings, set, onChange, MODES, TINTS } from './settings.js';
import { Renderer } from './renderer.js';
import { SignalBuffer, AudioInput } from './audio.js';
import { Demo } from './demo.js';
import { ScopeEngine } from './scope.js';
import { Cover } from './cover.js';
import { loadArt, tracePath, textPath } from './trace.js';
import * as auth from './auth.js';
import { api, explain } from './api.js';
import { Player } from './player.js';
import { Library } from './library.js';
import { buildKnobs, tintCss } from './ui.js';
import { hydrateIcons, setIcon, icon } from './icons.js';
import { h, toast, fmtTime, clamp, lerp, debounce } from './util.js';

// Spotify rejects "localhost" redirect URIs; the loopback IP works.
if (location.hostname === 'localhost') location.replace(location.href.replace('//localhost', '//127.0.0.1'));

const $ = (s) => document.querySelector(s);
const nowS = () => performance.now() / 1000;
const body = document.body;

// ---------------------------------------------------------------------------
// Core objects

const canvas = $('#scope');
let renderer = null;
try {
  renderer = new Renderer(canvas);
} catch (e) {
  $('#fallback').hidden = false;
  console.error(e);
}

const buf = new SignalBuffer();
const audio = new AudioInput(buf);
const demo = new Demo();
const engine = new ScopeEngine(buf);
const cover = new Cover(4096);
const player = new Player();
let library = null;
let source = 'demo'; // demo | off | tab | display | input
let albumTint = null;

// ---------------------------------------------------------------------------
// Art: traced paths and colours per album image, cached

const artCache = new Map();
const pathCache = new Map();
let brandPath = null;

function remember(map, key, value, cap) {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) map.delete(map.keys().next().value);
  return value;
}

function getArt(url) {
  if (!url) return Promise.resolve(null);
  const hit = artCache.get(url);
  return hit ? remember(artCache, url, hit, 40) : remember(artCache, url, loadArt(url).catch(() => null), 40);
}

async function getArtPath(url) {
  const art = await getArt(url);
  if (!art) return null;
  const key = `${url}|${settings.detail.toFixed(2)}`;
  const hit = pathCache.get(key);
  return remember(pathCache, key, hit || tracePath(art.data, { detail: settings.detail, points: cover.N }), 40);
}

function brand() {
  if (!brandPath) brandPath = textPath('PHOSPHOR', 'oscilloscope', cover.N);
  return brandPath;
}

let trackSeq = 0;
let titleTimer = 0;

async function showCover({ titleCard = false } = {}) {
  const seq = ++trackSeq;
  clearTimeout(titleTimer);
  const t = player.state.track;
  if (!t) {
    cover.show(brand(), nowS(), 1.5, 'text');
    return;
  }
  const artP = getArtPath(t.art);
  if (titleCard && settings.titleCards) {
    const card = textPath(t.name, t.artists, cover.N);
    if (card) cover.show(card, nowS(), 1.2, 'text');
    titleTimer = setTimeout(async () => {
      const p = await artP;
      if (seq === trackSeq && settings.mode === 'cover') cover.show(p || brand(), nowS(), 1.6, p ? 'art' : 'text');
    }, 2800);
  } else {
    const p = await artP;
    if (seq === trackSeq) cover.show(p || brand(), nowS(), 1.5, p ? 'art' : 'text');
  }
}

// ---------------------------------------------------------------------------
// Colour

function currentTint() {
  if (settings.tint === 'album') return albumTint || TINTS.p31.rgb;
  return TINTS[settings.tint]?.rgb || TINTS.p31.rgb;
}

function applyTint() {
  const rgb = currentTint();
  body.style.setProperty('--phos', tintCss(rgb, 1.25));
  body.style.setProperty('--phos-dim', tintCss(rgb, 0.45));
  knobs?.refreshTints();
}

// ---------------------------------------------------------------------------
// Signal source

const SOURCE_LABEL = { demo: 'Demo signal', off: 'No signal', tab: 'This tab', display: 'Shared audio', input: 'Audio input' };

function updateSourceUI() {
  const label = audio.active ? audio.label : SOURCE_LABEL[source];
  $('#source-label').textContent = label;
  $('#btn-source').dataset.state = audio.active ? 'live' : source === 'demo' ? 'demo' : 'off';
  for (const el of document.querySelectorAll('[data-source]')) el.classList.toggle('current', el.dataset.source === source);
}

async function setSource(kind, arg) {
  try {
    if (kind === 'demo' || kind === 'off') {
      audio.detach();
      buf.reset(48000);
    } else if (kind === 'tab') await audio.display(true);
    else if (kind === 'display') await audio.display(false);
    else if (kind === 'input') await audio.useInput(arg);
    source = kind;
    updateSourceUI();
    $('#source-dialog').close();
    if (audio.active) toast(`Listening to ${audio.label.toLowerCase()}`, { timeout: 2500 });
  } catch (e) {
    if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') toast('Capture cancelled.', { timeout: 2500 });
    else toast(e?.message || String(e), { kind: 'error', timeout: 9000 });
  }
}

audio.addEventListener('ended', () => {
  source = 'demo';
  buf.reset(48000);
  updateSourceUI();
  toast('Audio capture stopped. Showing the demo signal.', { action: { label: 'Reconnect', fn: openSource }, timeout: 8000 });
});

async function openSource() {
  const dlg = $('#source-dialog');
  const sel = $('#input-select');
  const canDisplay = !!navigator.mediaDevices?.getDisplayMedia;
  for (const el of dlg.querySelectorAll('[data-needs="display"]')) el.disabled = !canDisplay;
  $('#source-note').textContent = canDisplay
    ? 'Capture stays on this device: audio is analysed in the page and never sent anywhere.'
    : 'This browser cannot capture tab audio. Chrome or Edge can; an audio input works everywhere.';
  updateSourceUI();
  if (!dlg.open) dlg.showModal();
  try {
    const devs = await audio.inputs();
    sel.replaceChildren(
      ...(devs.length ? devs : [{ deviceId: '', label: '' }]).map((d, i) =>
        h('option', { value: d.deviceId, text: d.label || (i === 0 ? 'Default input' : `Input ${i + 1}`) })
      )
    );
  } catch {}
}

// ---------------------------------------------------------------------------
// Modes

function updateModeUI() {
  for (const b of document.querySelectorAll('.modes [data-mode]')) b.setAttribute('aria-selected', String(b.dataset.mode === settings.mode));
  $('#hud-mode').textContent = MODES.find((m) => m.id === settings.mode).label.toUpperCase();
}

onChange((key) => {
  if (key === 'mode') {
    updateModeUI();
    if (settings.mode === 'cover') showCover();
    renderer?.clear();
  }
  if (key === 'tint') applyTint();
  if (key === 'detail') {
    pathCache.clear();
    retrace();
  }
});

const retrace = debounce(() => {
  if (settings.mode === 'cover' && player.state.track) showCover();
}, 250);

// ---------------------------------------------------------------------------
// Transport and now playing

const el = {
  art: $('#np-art'),
  title: $('#np-title'),
  artist: $('#np-artist'),
  play: $('#tp-play'),
  pos: $('#tp-pos'),
  dur: $('#tp-dur'),
  fill: $('#tp-fill'),
  bar: $('#tp-bar'),
  shuffle: $('#tp-shuffle'),
  repeat: $('#tp-repeat'),
  vol: $('#tp-vol'),
  mute: $('#tp-mute'),
  device: $('#device-label'),
};

let seeking = null;
let lastVolume = 0.7;

function renderState() {
  const s = player.state;
  setIcon(el.play, s.paused ? 'play' : 'pause');
  el.play.setAttribute('aria-label', s.paused ? 'Play' : 'Pause');
  el.shuffle.classList.toggle('on', s.shuffle);
  el.repeat.classList.toggle('on', s.repeat !== 'off');
  setIcon(el.repeat, s.repeat === 'track' ? 'repeat1' : 'repeat');
  if (document.activeElement !== el.vol) {
    el.vol.value = String(Math.round(s.volume * 100));
    el.vol.style.setProperty('--p', `${Math.round(s.volume * 100)}%`);
  }
  setIcon(el.mute, s.volume === 0 ? 'mute' : 'volume');
  el.device.textContent = s.deviceName || 'No device';
  body.classList.toggle('has-track', !!s.track);
}

function renderTrack() {
  const t = player.state.track;
  el.title.textContent = t ? t.name : auth.isLoggedIn() ? 'Nothing playing' : 'Not connected';
  el.artist.textContent = t ? t.artists : auth.isLoggedIn() ? 'Pick something from the library' : 'Connect Spotify to play music';
  if (t?.thumb) {
    el.art.src = t.art || t.thumb;
    el.art.hidden = false;
  } else el.art.hidden = true;
  el.dur.textContent = fmtTime(t?.duration || 0);
  document.title = t ? `${t.name} · ${t.artists} — Phosphor` : 'Phosphor — oscilloscope for Spotify';
  library?.markPlaying(t?.uri);
}

player.addEventListener('state', renderState);
player.addEventListener('track', () => {
  renderTrack();
  const t = player.state.track;
  if (settings.mode === 'cover') showCover({ titleCard: !!t });
  else if (t) getArtPath(t.art); // warm the cache
  const art = t?.art;
  getArt(art).then((a) => {
    if (player.state.track?.art !== art) return; // a newer track arrived meanwhile
    albumTint = a?.tint || null;
    if (settings.tint === 'album') applyTint();
    else knobs?.refreshTints();
  });
});
player.addEventListener('error', (e) => toast(explain(e.detail), { kind: 'error', timeout: 7000 }));
player.addEventListener('local-ready', () => {
  body.classList.add('local-ready');
  if (!player.state.deviceId) player.set({ deviceName: 'This browser (ready)' });
});

let nudged = false;
player.addEventListener('state', () => {
  if (nudged || !player.isLocal || player.state.paused || audio.active) return;
  nudged = true;
  toast('Music is playing in this tab. Let the scope hear it?', {
    action: { label: 'Capture this tab', fn: () => setSource('tab') },
    timeout: 12000,
  });
});

function tickProgress() {
  const s = player.state;
  const dur = s.duration || 0;
  const pos = seeking != null ? seeking * dur : player.position;
  const p = dur ? clamp(pos / dur, 0, 1) : 0;
  el.fill.style.transform = `scaleX(${p})`;
  el.bar.style.setProperty('--p', `${p * 100}%`);
  const txt = fmtTime(pos);
  if (el.pos.textContent !== txt) el.pos.textContent = txt;
}

function barFraction(e) {
  const r = el.bar.getBoundingClientRect();
  return clamp((e.clientX - r.left) / r.width, 0, 1);
}
el.bar.addEventListener('pointerdown', (e) => {
  if (!player.state.track) return;
  el.bar.setPointerCapture(e.pointerId);
  seeking = barFraction(e);
});
el.bar.addEventListener('pointermove', (e) => {
  if (seeking != null) seeking = barFraction(e);
});
el.bar.addEventListener('pointerup', (e) => {
  if (seeking == null) return;
  const f = barFraction(e);
  seeking = null;
  player.seek(f * player.state.duration);
});
el.bar.addEventListener('pointercancel', () => (seeking = null));
el.bar.addEventListener('lostpointercapture', () => (seeking = null));
el.bar.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') player.seek(player.position + 5000);
  if (e.key === 'ArrowLeft') player.seek(player.position - 5000);
});

$('#tp-play').addEventListener('click', () => player.togglePlay());
$('#tp-next').addEventListener('click', () => player.next());
$('#tp-prev').addEventListener('click', () => player.prev());
el.shuffle.addEventListener('click', () => player.setShuffle(!player.state.shuffle));
el.repeat.addEventListener('click', () => player.cycleRepeat());
const sendVolume = debounce((v) => player.setVolume(v), 160);
el.vol.addEventListener('input', () => {
  const v = Number(el.vol.value) / 100;
  el.vol.style.setProperty('--p', `${el.vol.value}%`);
  player.state.volume = v;
  sendVolume(v);
});
el.mute.addEventListener('click', () => {
  const v = player.state.volume;
  if (v > 0) {
    lastVolume = v;
    player.setVolume(0);
  } else player.setVolume(lastVolume || 0.6);
});

// Devices popover
const devPop = $('#device-pop');
$('#tp-device').addEventListener('click', async (e) => {
  e.stopPropagation();
  if (!devPop.hidden) return (devPop.hidden = true);
  if (!auth.isLoggedIn()) return toast('Connect Spotify first.');
  devPop.hidden = false;
  devPop.replaceChildren(h('div', { class: 'pop-title', text: 'Play on' }), h('div', { class: 'sentinel' }, h('span', { class: 'spinner' })));
  try {
    const list = await player.devices();
    const rows = list.map((d) =>
      h(
        'button',
        {
          class: `pop-row${d.is_active ? ' active' : ''}`,
          onclick: () => {
            devPop.hidden = true;
            player.transfer(d.id);
          },
        },
        icon(d.type === 'Smartphone' ? 'device' : 'device'),
        h('span', { class: 'pop-name', text: d.id === player.localId ? 'This browser' : d.name }),
        h('span', { class: 'pop-sub', text: d.is_active ? 'Playing' : d.type })
      )
    );
    if (player.localId && !list.some((d) => d.id === player.localId))
      rows.unshift(
        h('button', { class: 'pop-row', onclick: () => ((devPop.hidden = true), player.transfer(player.localId)) }, icon('device'), h('span', { class: 'pop-name', text: 'This browser' }), h('span', { class: 'pop-sub', text: 'Phosphor' }))
      );
    devPop.replaceChildren(
      h('div', { class: 'pop-title', text: 'Play on' }),
      ...(rows.length ? rows : [h('div', { class: 'lib-note', text: 'No devices found. Open Spotify on a phone or computer.' })])
    );
  } catch (err) {
    devPop.replaceChildren(h('div', { class: 'lib-note err', text: explain(err) }));
  }
});
document.addEventListener('click', (e) => {
  if (!devPop.hidden && !devPop.contains(e.target)) devPop.hidden = true;
});

// ---------------------------------------------------------------------------
// Panels, chrome, keyboard

function togglePanel(name, force) {
  const panel = $(`#${name}`);
  const open = force ?? !panel.classList.contains('open');
  panel.classList.toggle('open', open);
  $(`#btn-${name}`)?.setAttribute('aria-pressed', String(open));
  if (open && window.innerWidth < 900) {
    const other = name === 'library' ? 'knobs' : 'library';
    $(`#${other}`).classList.remove('open');
    $(`#btn-${other}`)?.setAttribute('aria-pressed', 'false');
  }
  body.classList.toggle('lib-open', $('#library').classList.contains('open'));
  body.classList.toggle('knobs-open', $('#knobs').classList.contains('open'));
}

$('#btn-library').addEventListener('click', () => togglePanel('library'));
$('#btn-knobs').addEventListener('click', () => togglePanel('knobs'));
$('#btn-source').addEventListener('click', openSource);
$('#btn-full').addEventListener('click', toggleFullscreen);
$('#btn-shot').addEventListener('click', () => (shotPending = true));
$('#btn-hide').addEventListener('click', () => body.classList.toggle('immersive'));
for (const b of document.querySelectorAll('.modes [data-mode]')) b.addEventListener('click', () => set('mode', b.dataset.mode));
for (const b of document.querySelectorAll('#source-dialog [data-source]'))
  b.addEventListener('click', () => setSource(b.dataset.source, b.dataset.source === 'input' ? $('#input-select').value : undefined));
$('#source-close').addEventListener('click', () => $('#source-dialog').close());
$('#source-dialog').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

let idleTimer = 0;
function wake() {
  body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (document.fullscreenElement && !document.querySelector('.panel.open, dialog[open]')) body.classList.add('idle');
  }, 2800);
}
document.addEventListener('pointermove', wake);
document.addEventListener('keydown', wake);
document.addEventListener('fullscreenchange', wake);

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select, [contenteditable]') && e.key !== 'Escape') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === ' ') {
    e.preventDefault();
    player.togglePlay();
  } else if (k >= '1' && k <= '5') set('mode', MODES[Number(k) - 1].id);
  else if (k === 'ArrowRight' && e.shiftKey) player.next();
  else if (k === 'ArrowLeft' && e.shiftKey) player.prev();
  else if (k === 'f' || k === 'F') toggleFullscreen();
  else if (k === 'h' || k === 'H') body.classList.toggle('immersive');
  else if (k === 'l' || k === 'L') togglePanel('library');
  else if (k === 'k' || k === 'K') togglePanel('knobs');
  else if (k === 'a' || k === 'A') openSource();
  else if (k === 's' || k === 'S') shotPending = true;
  else if (k === '/') {
    e.preventDefault();
    togglePanel('library', true);
    $('.search input')?.focus();
  } else if (k === 'Escape') {
    if (body.classList.contains('immersive')) body.classList.remove('immersive');
    else for (const p of document.querySelectorAll('.panel.open')) togglePanel(p.id, false);
  } else if (k === '?') $('#help').hidden = !$('#help').hidden;
});

// ---------------------------------------------------------------------------
// Spotify session

function showWelcome() {
  $('#welcome').hidden = false;
  body.classList.remove('authed');
  renderTrack();
}

$('#btn-login').addEventListener('click', () => auth.login().catch((e) => toast(e.message, { kind: 'error' })));
$('#btn-login-top').addEventListener('click', () => auth.login().catch((e) => toast(e.message, { kind: 'error' })));
$('#btn-login-lib').addEventListener('click', () => auth.login().catch((e) => toast(e.message, { kind: 'error' })));
$('#help-close').addEventListener('click', () => ($('#help').hidden = true));
$('#btn-demo').addEventListener('click', () => {
  $('#welcome').hidden = true;
  body.classList.add('guest');
});

function logout() {
  auth.logout();
  player.sdk?.disconnect();
  location.href = '/';
}
window.addEventListener('phosphor:logged-out', () => {
  toast('Your Spotify session expired. Connect again to continue.', { kind: 'error', timeout: 0, action: { label: 'Connect', fn: () => auth.login() } });
});

async function startSpotify() {
  $('#welcome').hidden = true;
  body.classList.add('authed');
  let me = null;
  try {
    me = await api('/me');
  } catch (e) {
    if (e.status === 401 || e.status === 400 || !auth.isLoggedIn()) {
      auth.logout();
      body.classList.remove('authed');
      showWelcome();
      return;
    }
    toast(explain(e), { kind: 'error', timeout: 12000 });
  }
  library = new Library($('#library-body'), player, me, { onLogout: logout });
  player.premium = me?.product ? me.product === 'premium' : null;
  player.start();
  renderTrack();
  if (player.premium === false) {
    toast('Spotify Free: playing in the browser needs Premium, but Phosphor can still show and visualise what you play elsewhere.', { timeout: 12000 });
  } else {
    player.initSDK().catch((e) => toast(e.message, { kind: 'error', timeout: 9000 }));
  }
  if (window.innerWidth >= 900) togglePanel('library', true);
}

// ---------------------------------------------------------------------------
// Render loop

let knobs = null;
let shotPending = false;
let last = performance.now();
let segSmooth = 2;
const insets = { top: 0, bottom: 0, left: 0, right: 0 };
let hudAt = 0;
let fps = 60;

function targetInsets() {
  const wide = window.innerWidth >= 900;
  const imm = body.classList.contains('immersive');
  const top = imm ? 0 : $('.topbar').offsetHeight;
  const bottom = imm ? 0 : $('.transport').offsetHeight + 8;
  const lib = $('#library'),
    kn = $('#knobs');
  return {
    top,
    bottom,
    left: wide && !imm && lib.classList.contains('open') ? lib.offsetWidth + 16 : 0,
    right: wide && !imm && kn.classList.contains('open') ? kn.offsetWidth + 16 : 0,
  };
}

function hud(now) {
  if (now - hudAt < 120) return;
  hudAt = now;
  const L = engine.levels;
  const live = audio.active || source === 'demo';
  $('#hud-src').textContent = audio.active
    ? `${audio.label.toUpperCase()} · ${(buf.sampleRate / 1000).toFixed(1)} kHz`
    : source === 'demo'
      ? 'DEMO · 48.0 kHz'
      : 'NO SIGNAL';
  $('#hud-l').textContent = `L ${live ? L.l.toFixed(2) : '—'}`;
  $('#hud-r').textContent = `R ${live ? L.r.toFixed(2) : '—'}`;
  $('#hud-corr').textContent = `ρ ${live ? (L.corr >= 0 ? '+' : '') + L.corr.toFixed(2) : '—'}`;
  $('#corr-needle').style.transform = `translateX(${clamp(L.corr, -1, 1) * 50}%)`;
  $('#hud-gain').textContent = `×${engine.gain.toFixed(1)}`;
  const mono = audio.active && L.mono && settings.mode === 'xy';
  $('#hud-warn').textContent = mono ? 'MONO SOURCE · TRY PHASE MODE' : audio.active && !L.live ? 'NO AUDIO ON INPUT' : '';
}

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
  last = now;
  fps = lerp(fps, 1 / dt, 0.05);
  tickProgress();
  if (!renderer) return;

  renderer.resize();
  const tgt = targetInsets();
  const k = 1 - Math.exp(-dt * 9);
  for (const key of Object.keys(insets)) insets[key] = lerp(insets[key], tgt[key], k);
  renderer.layout(insets);

  if (source === 'demo' && !audio.active) demo.generate(buf, dt);
  const bands = source === 'demo' && !audio.active ? demo.bands : audio.update(dt);

  const t = nowS();
  const res = engine.frame(dt, settings, cover, bands, t);
  const scale = renderer.unitPx(res.square);
  const sigma = settings.beam * renderer.dpr;
  const decay = Math.pow(lerp(0.45, 0.965, settings.persistence), dt * 60);
  // Auto-exposure: keep the average trace brightness steady whatever the signal's speed.
  const segPx = Math.max(0.04, res.meanSeg * scale[1]);
  segSmooth = lerp(segSmooth, segPx, 1 - Math.exp(-dt * 6));
  const intensity = (settings.intensity * 0.55 * segSmooth * (1 - decay)) / (2.5 * sigma);

  renderer.render({
    points: engine.out,
    count: res.count,
    scale,
    sigma,
    intensity,
    decay,
    exposure: 1,
    bloom: settings.bloom,
    tint: currentTint(),
    graticule: settings.graticule,
    curve: settings.curve,
    time: t,
    flash: settings.mode === 'cover' ? bands.beat * settings.pulse : 0,
  });

  if (shotPending) {
    shotPending = false;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = h('a', { href: URL.createObjectURL(blob), download: `phosphor-${Date.now()}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('Screenshot saved', { timeout: 2000 });
    }, 'image/png');
  }
  hud(now);
}

// ---------------------------------------------------------------------------
// Boot

async function boot() {
  hydrateIcons();
  knobs = buildKnobs($('#knobs-body'), { getAlbumTint: () => albumTint, sampleRate: () => buf.sampleRate });
  applyTint();
  updateModeUI();
  updateSourceUI();
  renderState();
  renderTrack();
  cover.show(brand(), nowS(), 1.5, 'text');
  requestAnimationFrame((t) => {
    last = t;
    loop(t);
  });

  try {
    await auth.handleCallback();
  } catch (e) {
    toast(`Spotify login failed: ${e.message}`, { kind: 'error', timeout: 10000 });
  }
  if (auth.isLoggedIn()) startSpotify();
  else showWelcome();
  wake();
}

// Test hook for headless verification: /?debug exposes internals.
if (new URLSearchParams(location.search).has('debug'))
  window.__phosphor = { settings, set, cover, engine, buf, getArtPath, textPath, player, showArt: async (url) => cover.show(await getArtPath(url), nowS()) };

boot();
