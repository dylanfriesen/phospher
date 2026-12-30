// Phosphor: wires the renderer, signal sources, Spotify and the UI together.

import { settings, set, onChange, MODES, TINTS, DEFAULTS, applyLook, decodeLook, applyTemplate, decodeSetup, templates, snapshot, TEMPLATE_KEYS } from './settings.js';
import { Renderer } from './renderer.js';
import { SignalBuffer, AudioInput, BandDelay } from './audio.js';
import { Demo } from './demo.js';
import { ScopeEngine, canTurn } from './scope.js';
import { Cover } from './cover.js';
import { loadArt, tracePath, spiralPath, textPath, lyricPath } from './trace.js';
import { Lyrics } from './lyrics.js';
import { Show } from './show.js';
import { Account } from './account.js';
import { accountPage } from './account-ui.js';
import { RemoteHost } from './remote-host.js';
import { qr } from './qr.js';
import { ClipRecorder, clipsSupported } from './clip.js';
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
const cover = new Cover(8192);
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
  return hit ? remember(artCache, url, hit, 40) : remember(artCache, url, loadArt(url).catch(() => {
    artCache.delete(url); // a failed download may work next time
    return null;
  }), 40);
}

async function getArtPath(url) {
  const art = await getArt(url);
  if (!art) return null;
  const style = settings.coverStyle;
  const key = `${url}|${style}|${settings.detail.toFixed(2)}`;
  const hit = pathCache.get(key);
  const make = () =>
    style === 'spiral'
      ? spiralPath(art.data, { detail: settings.detail, points: cover.N })
      : tracePath(art.data, { detail: settings.detail, points: cover.N });
  return remember(pathCache, key, hit || make(), 40);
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

/** The colour a drop turns to: hot pink, or blue when the beam is pink already. */
const dropTint = () => (settings.tint === 'rose' ? TINTS.p7.rgb : [1, 0.2, 0.5]);

function applyTint() {
  const rgb = currentTint();
  body.style.setProperty('--phos', tintCss(rgb, 1.25));
  body.style.setProperty('--phos-dim', tintCss(rgb, 0.45));
  knobs?.refreshTints();
}

// ---------------------------------------------------------------------------
// Signal source

const SOURCE_LABEL = { demo: 'Demo signal', off: 'No signal', tab: 'This tab', display: 'Shared audio', input: 'Audio input', pc: 'This PC' };
const SRC_KEY = 'phosphor.source.v1';

// The last real input, so a reload is one click (or zero, for an already-permitted audio input).
function savedSource() {
  try {
    const s = JSON.parse(localStorage.getItem(SRC_KEY) || 'null');
    return s && ['tab', 'display', 'input', 'pc'].includes(s.kind) ? s : null;
  } catch {
    return null;
  }
}

function rememberSource(kind) {
  if (kind === 'demo' || kind === 'off') return localStorage.removeItem(SRC_KEY);
  const deviceId = kind === 'input' ? audio.stream?.getAudioTracks()[0]?.getSettings().deviceId || '' : kind === 'pc' ? audio.app : undefined;
  localStorage.setItem(SRC_KEY, JSON.stringify({ kind, deviceId, label: audio.label }));
}

function updateSourceUI() {
  const saved = !audio.active && savedSource();
  const label = audio.active ? (audio.waiting ? `${audio.label}: waiting` : audio.label) : saved ? `Reconnect ${saved.label || SOURCE_LABEL[saved.kind]}` : SOURCE_LABEL[source];
  $('#source-label').textContent = label;
  $('#btn-source').dataset.state = audio.active ? 'live' : saved ? 'saved' : source === 'demo' ? 'demo' : 'off';
  for (const el of document.querySelectorAll('[data-source]')) el.classList.toggle('current', el.dataset.source === source);
}

async function setSource(kind, arg, { quiet = false } = {}) {
  try {
    if (kind === 'demo' || kind === 'off') {
      audio.detach();
      buf.reset(48000);
    } else if (kind === 'tab') await audio.display(true);
    else if (kind === 'display') await audio.display(false);
    else if (kind === 'input') await audio.useInput(arg);
    else if (kind === 'pc') {
      await audio.helper(arg);
      audio.app = arg;
    }
    source = kind;
    rememberSource(kind);
    updateSourceUI();
    $('#source-dialog').close();
    if (audio.active && !quiet) toast(`Listening to ${audio.label.toLowerCase()}`, { timeout: 2500 });
    armResume();
  } catch (e) {
    if (e?.name === 'NoHelper') {
      updateSourceUI();
      toast(quiet ? 'The Phosphor helper is not running, so the scope can’t hear this PC.' : e.message, { kind: 'error', timeout: 9000, action: quiet ? { label: 'Try again', fn: () => setSource('pc', arg) } : undefined });
    } else if (kind === 'input' && e?.name === 'NotAllowedError') toast('The browser is blocking audio input for this site. Allow the microphone in its site settings.', { kind: 'error', timeout: 9000 });
    else if (e?.name === 'OverconstrainedError' || e?.name === 'NotFoundError') {
      toast('That audio input is not connected. Pick another one.', { kind: 'error', timeout: 7000 });
      openSource();
    } else if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') toast('Capture cancelled.', { timeout: 2500 });
    else toast(e?.message || String(e), { kind: 'error', timeout: 9000 });
  }
}

audio.addEventListener('ended', () => {
  source = 'demo';
  buf.reset(48000);
  updateSourceUI();
  const s = savedSource();
  toast('Audio capture stopped. Showing the demo signal.', {
    action: { label: 'Reconnect', fn: () => (s ? setSource(s.kind, s.deviceId) : openSource()) },
    timeout: 8000,
  });
});

audio.addEventListener('helper', updateSourceUI);

// Browsers keep an AudioContext suspended until the page gets a click or key press.
function armResume() {
  if (!audio.ctx || audio.ctx.state === 'running' || audio.kind === 'pc') return;
  toast('Click anywhere to start the audio.', { timeout: 6000 });
  const go = () => {
    audio.ctx?.resume();
    removeEventListener('pointerdown', go, true);
    removeEventListener('keydown', go, true);
  };
  addEventListener('pointerdown', go, true);
  addEventListener('keydown', go, true);
}

async function restoreSource() {
  const s = savedSource();
  if (!s) return;
  if (s.kind === 'pc') return setSource('pc', s.deviceId, { quiet: true });
  if (s.kind === 'input') {
    // Microphone-style permission persists per site, so an input can reconnect without asking.
    let state = 'prompt';
    try {
      state = (await navigator.permissions.query({ name: 'microphone' })).state;
    } catch {}
    if (state === 'granted') return setSource('input', s.deviceId, { quiet: true });
  }
  // Screen and tab capture always need a fresh click and the browser's picker.
  updateSourceUI();
  toast(`Last time Phosphor listened to ${(s.label || SOURCE_LABEL[s.kind]).toLowerCase()}.`, {
    action: { label: 'Reconnect', fn: () => setSource(s.kind, s.deviceId) },
    timeout: 15000,
  });
}

function onSourcePill() {
  const s = savedSource();
  if (!audio.active && s) setSource(s.kind, s.deviceId);
  else openSource();
}

async function openSource() {
  const dlg = $('#source-dialog');
  const sel = $('#input-select');
  const canDisplay = !!navigator.mediaDevices?.getDisplayMedia;
  $('#pc-option').hidden = !/Windows/.test(navigator.userAgent);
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

// How the current mode was chosen: by you, by the auto picker, or from a remembered choice.
let modeHow = 'user';
const PREF_KEY = 'phosphor.modePrefs.v1';
const prefs = (() => {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    return { track: p.track || {}, artist: p.artist || {} };
  } catch {
    return { track: {}, artist: {} };
  }
})();
const firstArtist = (t) => (t?.artists || '').split(',')[0].trim().toLowerCase();

function trimMap(m, cap) {
  const keys = Object.keys(m);
  for (let i = 0; i < keys.length - cap; i++) delete m[keys[i]];
}

function setMode(mode, how = 'user') {
  modeHow = how;
  if (how === 'user') show.touch(nowS());
  if (how === 'user') {
    autoState.decided = true; // a manual pick is never overridden for this track
    const t = player.state.track;
    if (t && auth.isLoggedIn()) {
      delete prefs.track[t.uri];
      prefs.track[t.uri] = mode;
      const a = firstArtist(t);
      if (a) {
        delete prefs.artist[a];
        prefs.artist[a] = mode;
      }
      trimMap(prefs.track, 500);
      trimMap(prefs.artist, 300);
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    }
  }
  if (settings.mode === mode) updateModeUI();
  else set('mode', mode);
}

// Auto mode: wide stereo (low L/R correlation, e.g. oscilloscope music) -> XY; mostly mono -> Phase.
let autoState = { uri: null, t0: 0, sum: 0, w: 0, decided: true };

function autoOnTrack(t) {
  autoState = { uri: t?.uri || null, t0: performance.now(), sum: 0, w: 0, decided: !t || !settings.autoPick };
  if (autoState.decided) return;
  const remembered = prefs.track[t.uri] || prefs.artist[firstArtist(t)];
  if (remembered) {
    autoState.decided = true;
    if (remembered !== settings.mode) setMode(remembered, 'saved');
    else (modeHow = 'saved'), updateModeUI();
  }
}

function autoTick(dt) {
  if (autoState.decided || !settings.autoPick || !audio.active || player.state.paused) return;
  if (['cover', 'spectrum', 'tunnel'].includes(settings.mode)) return void (autoState.decided = true);
  const since = performance.now() - autoState.t0;
  if (since < 1500 || !engine.levels.live) return; // skip the crossfade from the last song
  autoState.sum += engine.levels.corr;
  autoState.w += 1;
  if (since < 5000 || autoState.w < 8) return; // about 3.5 s of listening, by the clock
  autoState.decided = true;
  const corr = autoState.sum / autoState.w;
  const pick = corr < 0.5 ? 'xy' : 'phase';
  if (pick !== settings.mode) {
    setMode(pick, 'auto');
    toast(`Auto: ${pick === 'xy' ? 'XY (wide stereo)' : 'Phase (mostly mono)'}. Pick a mode to override it.`, { timeout: 3500 });
  } else (modeHow = 'auto'), updateModeUI();
}

function updateModeUI() {
  for (const b of document.querySelectorAll('.modes [data-mode]')) b.setAttribute('aria-selected', String(b.dataset.mode === settings.mode));
  const nav = $('.modes'), on = nav.querySelector(`[data-mode="${settings.mode}"]`);
  if (nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
  const tag = modeHow === 'auto' ? ' · AUTO' : modeHow === 'saved' ? ' · SAVED' : '';
  $('#hud-mode').textContent = MODES.find((m) => m.id === settings.mode).label.toUpperCase() + tag;
}

onChange((key) => {
  if (key === 'mode') {
    updateModeUI();
    if (settings.mode === 'cover') showCover();
    renderer?.clear();
  }
  if (key === 'tint') applyTint();
  if (key === 'detail' || key === 'coverStyle') {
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
}

player.addEventListener('state', renderState);
player.addEventListener('track', () => {
  renderTrack();
  const t = player.state.track;
  autoOnTrack(t);
  loadLyrics();
  followMusic();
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
  if (el.pos.textContent !== txt) {
    el.pos.textContent = txt;
    el.bar.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    el.bar.setAttribute('aria-valuetext', `${txt} of ${fmtTime(dur)}`);
  }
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
        icon('device'),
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
$('#btn-source').addEventListener('click', onSourcePill);
$('#btn-full').addEventListener('click', toggleFullscreen);
$('#btn-shot').addEventListener('click', () => (shotPending = true));
$('#btn-hide').addEventListener('click', () => body.classList.toggle('immersive'));
for (const b of document.querySelectorAll('.modes [data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
for (const b of document.querySelectorAll('#source-dialog [data-source]'))
  b.addEventListener('click', () => setSource(b.dataset.source, b.dataset.source === 'input' ? $('#input-select').value : b.dataset.source === 'pc' ? $('#pc-app').value : undefined));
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

// Keep the display on while the scope fills the screen: nobody touches the mouse during a song.
let wakeLock = null;
async function keepAwake() {
  const want = !document.hidden && (!!document.fullscreenElement || body.classList.contains('immersive'));
  if (!want) {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  } else if (!wakeLock && navigator.wakeLock) {
    try {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => wakeLock === lock && (wakeLock = null));
      if (wakeLock) return void lock.release();
      wakeLock = lock;
      keepAwake(); // the page may have left fullscreen while we waited
    } catch {} // low battery, or not allowed: the screen just follows its usual timeout
  }
}
document.addEventListener('fullscreenchange', keepAwake);
document.addEventListener('visibilitychange', keepAwake);
new MutationObserver(keepAwake).observe(body, { attributes: true, attributeFilter: ['class'] });

// Did focus last move by keyboard? (:focus-visible can't tell: it turns on at any key press after a click.)
let tabbed = false;
document.addEventListener('pointerdown', () => (tabbed = false), true);

document.addEventListener('keydown', (e) => {
  const k = e.key;
  if (k === 'Tab') tabbed = true;
  // A slider keeps focus after a drag, so it only claims the keys that move it.
  const slider = e.target.matches?.('input[type="range"]');
  if (slider ? /^(Arrow|Page|Home|End)/.test(k) : e.target.closest?.('input, textarea, select, [contenteditable]') && k !== 'Escape') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return; // the dialog has the keyboard, including its own Escape
  // Space presses a button reached with Tab. After a mouse click it still means play / pause.
  if (k === ' ' && tabbed && e.target.matches?.('button')) return;
  // Shift+1..9: apply saved template 1..9 (by key position, so it works on any keyboard layout).
  if (e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
    const t = templates()[Number(e.code.slice(5)) - 1];
    if (t) {
      e.preventDefault();
      applyTemplate(t.values);
      showValue(`Template ${e.code.slice(5)} · ${t.name}`);
    }
    return;
  }
  if (k === ' ') {
    e.preventDefault();
    player.togglePlay();
  } else if (k >= '1' && k <= String(MODES.length)) setMode(MODES[Number(k) - 1].id);
  else if (k === 'ArrowRight' && e.shiftKey) player.next();
  else if (k === 'ArrowLeft' && e.shiftKey) player.prev();
  else if (k === 'f' || k === 'F') toggleFullscreen();
  else if (k === 'h' || k === 'H') body.classList.toggle('immersive');
  else if (k === 'l' || k === 'L') togglePanel('library');
  else if (k === 'k' || k === 'K') togglePanel('knobs');
  else if (k === 'a' || k === 'A') openSource();
  else if (k === 's' || k === 'S') shotPending = true;
  else if (k === 'c' || k === 'C') set('coverStyle', settings.coverStyle === 'spiral' ? 'lines' : 'spiral');
  else if (k === 'v' || k === 'V') saveClip();
  else if (k === 't' || k === 'T') set('autoShow', !settings.autoShow);
  else if (k === 'y' || k === 'Y') cycleLyrics();
  else if (k === 'r') setRun(run === 'stop' ? 'run' : 'stop');
  else if (k === 'R') setRun('single');
  else if (k === '0') resetView();
  else if (k === '/') {
    e.preventDefault();
    togglePanel('library', true);
    $('.search input')?.select();
  } else if (k === 'Escape') {
    if (!$('#help').hidden) $('#help').hidden = true;
    else if (!devPop.hidden) devPop.hidden = true;
    else if (body.classList.contains('immersive')) body.classList.remove('immersive');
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
// Run / Stop / Single

let run = 'run'; // run | stop | single (one fresh frame, then stop)
function setRun(state) {
  run = state;
  const b = $('#btn-run');
  b.dataset.state = state === 'stop' ? 'stop' : 'run';
  b.querySelector('span').textContent = state === 'stop' ? 'Stop' : 'Run';
  b.setAttribute('aria-pressed', String(state === 'stop'));
}
$('#btn-run').addEventListener('click', () => setRun(run === 'stop' ? 'run' : 'stop'));
$('#btn-single').addEventListener('click', () => setRun('single'));

// ---------------------------------------------------------------------------
// Signal conditioning

const applyFilters = () => buf.setFilters({ ac: settings.coupling === 'ac', lowpass: settings.lowpass });
onChange((key) => {
  if (key === 'coupling' || key === 'lowpass') applyFilters();
  if (key === 'readout') body.classList.toggle('no-readout', !settings.readout);
});

// ---------------------------------------------------------------------------
// Mouse on the screen: scroll = zoom (Sweep: time/div), drag = move, Shift-drag = rotate, double-click = reset

let flashTimer = 0;
function showValue(text) {
  const el = $('#vflash');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => el.classList.remove('on'), 900);
}
const timeLabel = (ms) => (ms < 1 ? `${Math.round(ms * 1000)} µs` : `${ms.toFixed(ms < 10 ? 2 : 1)} ms`);

function resetView() {
  for (const k of ['zoom', 'ch1Pos', 'ch2Pos', 'rotation', 'spin', 'hPos']) set(k, DEFAULTS[k]);
  showValue('View reset');
}

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const up = e.deltaY < 0;
  if (settings.mode === 'sweep' && !e.altKey) {
    set('timeDiv', clamp(settings.timeDiv * (up ? 1 / 1.12 : 1.12), 0.05, 20));
    showValue(`${timeLabel(settings.timeDiv)} / div`);
  } else {
    set('zoom', clamp(settings.zoom * (up ? 1.08 : 1 / 1.08), 0.25, 4));
    showValue(`Zoom ×${settings.zoom.toFixed(2)}`);
  }
}, { passive: false });

let pan = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !renderer) return;
  canvas.setPointerCapture(e.pointerId);
  pan = { x: e.clientX, y: e.clientY, s: { ...settings } };
  body.classList.add('panning');
});
canvas.addEventListener('pointermove', (e) => {
  if (!pan) return;
  const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
  const d = renderer.dpr, R = renderer.rect;
  const ux = R.hh / d, uy = R.hh / d; // CSS px per scope unit
  if (e.shiftKey && canTurn(settings.mode, settings)) {
    let r = pan.s.rotation + dx * 0.5;
    r = ((((r + 180) % 360) + 360) % 360) - 180;
    set('rotation', Math.round(r));
    showValue(`Rotation ${Math.round(r)}°`);
  } else if (settings.mode === 'sweep') {
    set('hPos', clamp(pan.s.hPos + dx / (R.hw / d), -1, 1));
    set('ch1Pos', clamp(pan.s.ch1Pos - dy / uy, -1, 1));
    showValue(`H ${Math.round(settings.hPos * 50)}%  ·  CH1 ${(settings.ch1Pos * 4).toFixed(2)} div`);
  } else {
    set('ch1Pos', clamp(pan.s.ch1Pos + dx / ux, -1, 1));
    set('ch2Pos', clamp(pan.s.ch2Pos - dy / uy, -1, 1));
    showValue(`X ${(settings.ch1Pos * 4).toFixed(2)}  ·  Y ${(settings.ch2Pos * 4).toFixed(2)} div`);
  }
});
const endPan = () => {
  pan = null;
  body.classList.remove('panning');
};
canvas.addEventListener('pointerup', endPan);
canvas.addEventListener('pointercancel', endPan);
canvas.addEventListener('dblclick', resetView);

// ---------------------------------------------------------------------------
// On-screen readouts, like a scope's: per-division scales, timebase, trigger, frequency

const perDiv = (v) => (v >= 1 ? `${v.toFixed(2)}` : v >= 0.01 ? `${Math.round(v * 1000)}m` : `${(v * 1000).toFixed(1)}m`);
let readAt = 0;
function readout(now) {
  if (!settings.readout || now - readAt < 120 || !renderer) return;
  readAt = now;
  const R = renderer.rect, d = renderer.dpr, el = $('#readout');
  el.style.left = `${(R.cx - R.hw) / d}px`;
  el.style.width = `${(2 * R.hw) / d}px`;
  el.style.top = `${(renderer.h - (R.cy - R.hh)) / d - 22}px`;
  const s = settings, g = engine.gain, z = s.zoom, mode = s.mode, M = engine.measure;
  const amp = mode === 'sweep' ? (s.dual ? 0.42 : 0.92) : mode === 'polar' ? 0.36 : 1;
  const ch = (n) => {
    const v = 0.25 / (g * s[`ch${n}Gain`] * z * amp); // full-scale units per division
    return `<b class="c${n}">CH${n}</b> ${perDiv(v)}/div${s[`ch${n}Inv`] ? ' ↕' : ''}`;
  };
  let mid;
  if (mode === 'sweep') mid = `${timeLabel(s.mag10 ? s.timeDiv / 10 : s.timeDiv)}/div${s.mag10 ? ' ×10' : ''}${s.hPos ? ` · H ${Math.round(s.hPos * 50)}%` : ''}`;
  else if (mode === 'phase') mid = `PHASE τ ${((s.tau / buf.sampleRate) * 1000).toFixed(2)} ms`;
  else if (mode === 'polar') mid = `POLAR ${(s.timeDiv * 10).toFixed(0)} ms`;
  else if (mode === 'cover') mid = 'COVER';
  else if (mode === 'spectrum') mid = '32 Hz – 16 kHz';
  else if (mode === 'tunnel') mid = 'TUNNEL';
  else mid = `XY${s.rotate ? ' M/S' : ''}${s.swapXY ? ' Y↔X' : ''}`;
  if (s.rotation && canTurn(mode, s)) mid += ` · ${s.rotation}°`;
  if (z !== 1) mid += ` · ×${z.toFixed(2)}`;
  let right = M.freq ? `f ≈ ${M.freq >= 1000 ? `${(M.freq / 1000).toFixed(2)} kHz` : `${Math.round(M.freq)} Hz`}` : 'f —';
  if (mode === 'sweep') {
    const src = { mid: 'MID', l: 'CH1', r: 'CH2' }[s.trigSource];
    const state = { trig: "TRIG'D", auto: 'AUTO', wait: 'WAIT' }[M.trig];
    right = `T ${s.trigSlope === 'fall' ? '↘' : '↗'} ${src} ${(s.trigLevel * 4).toFixed(2)} <i class="t-${M.trig}">${state}</i> · ${right}`;
  }
  const filt = [s.coupling === 'ac' ? 'AC' : '', s.lowpass ? `LP ${s.lowpass >= 1000 ? `${(s.lowpass / 1000).toFixed(1)}k` : s.lowpass}` : ''].filter(Boolean).join(' ');
  const html = `<span>${ch(1)}  ${ch(2)}${filt ? `  <em>${filt}</em>` : ''}</span><span>${mid}</span><span>${right}  <i class="run-${run === 'stop' ? 'stop' : 'run'}">${run === 'stop' ? 'STOP' : 'RUN'}</i></span>`;
  if (el.innerHTML !== html) el.innerHTML = html; // every value here is a number or a fixed label
}

// ---------------------------------------------------------------------------
// Render loop

let knobs = null;
let shotPending = false;
let last = performance.now();
const segSmooth = [];

// Ultrawide (a 21:9 or wider window): by default one scope with the graticule widened to fill
// the screen (square figures stay square in the middle, Sweep uses the full width). "Three
// screens" instead adds live side screens: XY (Phase when XY is in the middle) and Sweep.
let lastPlanKey = '';
function screenPlan() {
  const w = innerWidth - insets.left - insets.right;
  const h = innerHeight - insets.top - insets.bottom;
  // The window's own shape decides (21:9 is 2.33, 16:9 is 1.78); the free area must still be wide
  // once the bars and panels are taken out.
  const ultra = settings.ultraLayout !== 'off' && innerWidth / innerHeight >= 2.1 && h > 0 && w / h >= 2.2;
  const m = settings.mode;
  const three = ultra && settings.ultraLayout === 'three' && m !== 'sweep';
  const plan = !ultra
    ? [{ mode: m }]
    : three
      ? [{ mode: m === 'xy' ? 'phase' : 'xy', side: true }, { mode: m }, { mode: 'sweep', side: true }]
      : [{ mode: m, wide: true }];
  const key = plan.map((p) => p.mode + (p.wide ? '+' : '')).join(',');
  if (key !== lastPlanKey) {
    lastPlanKey = key;
    renderer?.clear(); // don't leave the old screens' glow behind
    body.classList.toggle('ultra', ultra);
  }
  return plan;
}
const insets = { top: 0, bottom: 0, left: 0, right: 0 };
let hudAt = 0;
let fps = 60;

function targetInsets() {
  const wide = window.innerWidth >= 900;
  const imm = body.classList.contains('immersive');
  const top = imm ? 0 : $('.topbar').offsetHeight;
  const bottom = (imm ? 0 : $('.transport').offsetHeight + 8) + (lyEl.hidden ? 0 : 70);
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

const bandDelay = new BandDelay();

/** Mean distance between neighbouring points of a path, skipping where the beam is off. */
function meanStep(p) {
  let sum = 0, n = 0;
  for (let i = 2; i < p.length; i += 2) {
    if (p[i] > 1e5 || p[i - 2] > 1e5) continue;
    sum += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
    n++;
  }
  return n ? sum / n : 0;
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
  const plan = screenPlan();
  const rects = renderer.layout(insets, plan);

  if (source === 'demo' && !audio.active) demo.generate(buf, dt);
  autoTick(dt);
  const t = nowS();
  const bands = bandDelay.next(source === 'demo' && !audio.active ? demo.bands : audio.update(dt, settings.hitSense), t, settings.delay);

  const results = engine.frame(dt, settings, cover, bands, t, plan.map((p, i) => ({ mode: p.mode, divs: rects[i].div[0] })));
  show.tick(t, settings.showEvery, { fired: engine.drop.fired, hit: bands.hit, playing: engine.levels.live || source === 'demo' });
  // Drop (Polar): calm parts are dimmer with long, smoky trails; a drop is bright, crisp and changes colour.
  const D = settings.mode === 'polar' ? settings.drop : 0, wild = D * engine.drop.level;
  const persistence = lerp(settings.persistence, Math.max(settings.persistence, 0.8), D - wild);
  const mood = 1 - 0.3 * D + 0.55 * wild;
  const sigma = settings.beam * renderer.dpr;
  // Stopped: the screen holds its last picture. Single: one fresh frame, then stop.
  const frozen = run === 'stop';
  const decay = frozen ? 1 : run === 'single' ? 0 : Math.pow(lerp(0.45, 0.965, persistence), dt * 60);
  if (frozen) for (const r of results) r.count = 0;
  if (run === 'single') setRun('stop');
  const traces = results.map((res, i) => {
    const scale = renderer.unitPx(res.square, i);
    // Auto-exposure per screen: keep the average trace brightness steady whatever the signal's speed.
    const segPx = Math.max(0.04, res.meanSeg * scale[1]);
    segSmooth[i] = lerp(segSmooth[i] ?? segPx, segPx, 1 - Math.exp(-dt * 6));
    const side = plan[i].side ? 0.85 : 1;
    const intensity = (side * mood * settings.intensity * 0.55 * segSmooth[i] * (1 - decay)) / (2.5 * sigma);
    // A hit flashes the main shape brighter for a moment.
    return { points: res.points, count: res.count, scale, intensity: intensity * (1 + 0.9 * (res.flash || 0)), screen: i, lref: segSmooth[i], extras: res.extras };
  });
  // Hit rings ride along as extra traces on the same screen, each at its own fading brightness.
  for (const tr of [...traces]) {
    for (const x of tr.extras || []) {
      // A wider beam carries the same energy, so it is dimmer per pixel: the ring diffuses rather than glows.
      const soft = x.soft || 1;
      traces.push({ points: x.points, count: frozen ? 0 : x.count, scale: tr.scale, intensity: (tr.intensity * 1.35 * x.fade) / soft, sigma: sigma * soft, screen: tr.screen, lref: tr.lref });
    }
  }

  const words = tickLyrics(t);
  if (words && !frozen) {
    const i = Math.max(0, plan.findIndex((p) => !p.side)), n = words.path.length / 2;
    const scale = renderer.unitPx(true, i);
    words.seg ??= meanStep(words.path);
    const px = Math.max(0.04, words.seg * scale[1]);
    const amt = clamp((t - words.t0) / 0.12, 0, 1);
    traces.push({ points: words.path, count: n, scale, intensity: (amt * settings.intensity * 0.6 * px * (1 - decay)) / (2.5 * sigma), sigma: sigma * 0.8, screen: i, lref: px });
  }

  renderer.render({
    traces,
    sigma,
    decay,
    exposure: 1,
    bloom: settings.bloom * mood,
    tint: settings.dropColor && wild > 0 ? currentTint().map((v, i) => lerp(v, dropTint()[i], wild)) : currentTint(),
    graticule: settings.graticule,
    gratStyle: settings.gratStyle,
    curve: settings.curve,
    velocity: settings.velocity,
    afterglow: settings.afterglow,
    flashDecay: frozen ? 1 : Math.pow(0.42, dt * 60),
    time: t,
    flash: settings.mode === 'cover' ? bands.beat * settings.pulse : 0,
  });
  tickClip(t);
  readout(now);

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
// Templates that go with the music

let byShow = false;
// You turned a dial or picked a template: Auto show leaves it up for a full turn.
onChange((key) => !byShow && settings.autoShow && TEMPLATE_KEYS.includes(key) && show.touch(nowS()));

const show = new Show({
  snapshot,
  apply: (t, why) => {
    byShow = true;
    applyTemplate(t.values);
    byShow = false;
    autoState.decided = true; // this choice wins over Auto mode's
    if (t.name) showValue(t.name);
    else if (why === 'back') showValue('Your setup');
  },
});
let musicKey = '';
function followMusic() {
  const s = player.state;
  if (!s.track) return; // between songs, or not connected yet
  const key = `${s.track.uri}|${s.contextUri}`;
  if (key === musicKey) return;
  musicKey = key;
  show.music(s.track.uri, s.contextUri, nowS());
  knobs?.refreshMusic();
}
player.addEventListener('state', followMusic);

/** What is playing that a template can be tied to. */
function pinnable() {
  const { track: t, contextUri: c } = player.state, out = [];
  if (!t) return out;
  out.push({ uri: t.uri, name: t.name, kind: 'song' });
  const kind = c?.match(/^spotify:(playlist|album|artist):/)?.[1];
  if (kind) out.push({ uri: c, kind, name: kind === 'album' ? t.album : library?.playlists.find((p) => p.uri === c)?.name || show.pins[c]?.name || '' });
  else if (c?.endsWith(':collection')) out.push({ uri: c, kind: 'playlist', name: 'Liked Songs' });
  return out;
}
function pin(item, ref) {
  show.setPin(item.uri, ref, item.name, item.kind);
  if (player.state.track) show.music(player.state.track.uri, player.state.contextUri, nowS());
}
onChange((key) => {
  if (key !== 'autoShow') return;
  if (settings.autoShow) show.start(nowS());
  else show.stop();
  showValue(settings.autoShow ? 'Auto show on' : 'Auto show off');
});

// ---------------------------------------------------------------------------
// Optional account: templates and settings on every device

const account = new Account({
  setup: () => ({ ...settings, ...show.base }), // your own setup, not the one Auto show has up
  apply: (s) => {
    if (show.base) {
      show.base = { ...show.base, ...Object.fromEntries(Object.entries(s).filter(([k]) => k in show.base)) };
      for (const k of Object.keys(s)) if (!(k in show.base)) set(k, s[k]);
    } else for (const k of Object.keys(s)) if (k !== 'mode') set(k, s[k]);
    if (!show.base && s.mode) set('mode', s.mode);
  },
  changed: (key) => {
    if (key === 'pins' || key === 'stars') show.reload();
    knobs?.refreshMusic();
  },
});
for (const d of document.querySelectorAll('dialog.sheet')) {
  d.addEventListener('click', (e) => (e.target === d || e.target.closest('[data-close]')) && d.close());
}
$('#btn-account').addEventListener('click', () => {
  accountPage($('#account-body'), account);
  $('#account-dialog').showModal();
});
account.addEventListener('change', () => $('#btn-account').classList.toggle('on', !!account.me));
account.probe().then((ok) => {
  $('#btn-account').hidden = !ok;
  $('#btn-account').classList.toggle('on', !!account.me);
  $('#btn-remote').hidden = !ok;
  if (!ok) return;
  account.start();
  remote.resume();
});

// ---------------------------------------------------------------------------
// Phone remote

const remote = new RemoteHost({ player, tint: currentTint, playlists: () => (library ? library.playlists : null) });
remote.addEventListener('set', ({ detail: { key, value } }) => (key === 'mode' ? setMode(value) : set(key, value)));
remote.addEventListener('change', () => {
  $('#btn-remote').classList.toggle('on', remote.phones > 0);
  $('#remote-state').textContent = remote.phones ? `${remote.phones} phone${remote.phones === 1 ? '' : 's'} connected.` : 'No phone connected yet.';
});
function drawRemote(fresh) {
  remote.open(fresh);
  const m = qr(remote.link), n = m.length + 8;
  const d = m.flatMap((row, r) => row.map((on, c) => (on ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join('');
  $('#qr').innerHTML = `<svg viewBox="0 0 ${n} ${n}" role="img" aria-label="QR code for the remote" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`; // only numbers go in
  remote.dispatchEvent(new Event('change'));
}
$('#btn-remote').addEventListener('click', () => {
  drawRemote(false);
  $('#remote-dialog').showModal();
});
$('#remote-new').addEventListener('click', () => drawRemote(true));
$('#remote-copy').addEventListener('click', () => navigator.clipboard.writeText(remote.link).then(() => toast('Link copied. Anyone who has it can control this screen.', { timeout: 3500 }), () => toast('Could not copy the link.')));

// ---------------------------------------------------------------------------
// Clips: the last 15 seconds, always ready to save

const clip = new ClipRecorder();
audio.onsound = (l, r, rate) => clip.sound(l, r, rate, nowS());
$('#btn-clip').hidden = !clipsSupported();
$('#btn-clip').addEventListener('click', saveClip);

let clipRetry = 0;
function tickClip(now) {
  const want = settings.clips && clipsSupported() && now > 3; // let the page settle first
  const portrait = innerHeight > innerWidth;
  if (clip.on && (!want || clip.portrait !== portrait) && clip.venc) clip.stop();
  if (want && !clip.on && now > clipRetry) {
    clipRetry = now + 30; // if it cannot start, do not hammer it
    clip.start(portrait).catch(() => {});
  }
  if (!clip.on || !renderer) return;
  const R = renderer.rect, wide = renderer.rects.length > 1;
  const at = settings.lyrics !== 'off' && lyrics.lines && !lyEl.hidden ? $('#ly-now').textContent : '';
  const T = player.state.track;
  const rgb = currentTint().map((v) => Math.round(255 * Math.min(1, v * 0.75 + 0.25)));
  clip.frame(canvas, { cx: R.cx, cy: renderer.h - R.cy, hw: wide ? renderer.w / 2.2 : R.hw, hh: R.hh }, now, {
    color: `rgb(${rgb.join(' ')})`, title: T?.name || '', artist: T?.artists || '', lyric: at === '· · ·' ? '' : at,
  });
}

let savingClip = false;
async function saveClip() {
  if (!clipsSupported()) return toast('This browser cannot make clips. Chrome and Edge can.');
  if (!settings.clips) {
    set('clips', true);
    return toast('Clips are on now. Give it a few seconds, then press V again.');
  }
  if (savingClip) return;
  savingClip = true;
  try {
    const file = await clip.save();
    if (!file) return void toast('Nothing to save yet. Give it a few seconds.');
    const name = (player.state.track?.name || 'phosphor').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'phosphor';
    const a = h('a', { href: URL.createObjectURL(file), download: `${name} - phosphor.mp4` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    toast(`Clip saved (${(file.size / 1e6).toFixed(1)} MB)${audio.active ? '' : '. No sound: nothing is being captured'}`, { timeout: 3500 });
  } catch (e) {
    toast(`Could not save the clip: ${e.message}`, { kind: 'error' });
  } finally {
    savingClip = false;
  }
}

// ---------------------------------------------------------------------------
// Lyrics: a line under the scope, or words drawn by the beam

const lyrics = new Lyrics();
const lyEl = $('#lyrics'), lyBtn = $('#btn-lyrics');
const beamLines = new Map(); // text -> path
let lyShown = '';
let lyBeam = null; // { path, t0 }

async function loadLyrics() {
  if (settings.lyrics === 'off') return;
  await lyrics.load(player.state.track);
  const none = !!player.state.track && lyrics.state === 'none';
  lyBtn.classList.toggle('none', none);
  lyBtn.title = none ? 'No synced lyrics for this song (Y)' : 'Lyrics (Y)';
}

function cycleLyrics() {
  const order = ['off', 'line', 'beam'];
  set('lyrics', order[(order.indexOf(settings.lyrics) + 1) % 3]);
}

onChange((key) => {
  if (key !== 'lyrics') return;
  lyBtn.setAttribute('aria-pressed', String(settings.lyrics !== 'off'));
  const label = { off: 'Lyrics off', line: 'Lyrics below', beam: 'Lyrics by beam' }[settings.lyrics];
  showValue(label);
  loadLyrics().then(() => {
    if (settings.lyrics === 'off') return;
    if (lyrics.state === 'none') showValue(`${label} · none for this song`);
    if (lyrics.state === 'error') showValue('Could not reach the lyrics site');
  });
});
lyBtn.addEventListener('click', cycleLyrics);
lyBtn.setAttribute('aria-pressed', String(settings.lyrics !== 'off'));

function beamLine(text) {
  if (!beamLines.has(text)) remember(beamLines, text, lyricPath(text), 12);
  return beamLines.get(text);
}

/** Called every frame. Returns the path the beam should add, if any. */
function tickLyrics(now) {
  const on = settings.lyrics !== 'off' && !!lyrics.lines && lyrics.uri === player.state.track?.uri;
  const line = on && settings.lyrics === 'line';
  if (lyEl.hidden === line) {
    lyEl.hidden = !line;
    body.classList.toggle('has-lyrics', line);
  }
  if (!on) return (lyShown = ''), (lyBeam = null);
  const at = lyrics.at(player.position - settings.delay + settings.lyricShift * 1000);
  const key = `${settings.lyrics}|${lyrics.uri}|${at.i}|${at.text}`;
  if (key !== lyShown) {
    lyShown = key;
    if (line) {
      const a = $('#ly-now');
      a.textContent = at.text || '· · ·';
      a.classList.toggle('rest', !at.text);
      $('#ly-next').textContent = at.next;
      a.getAnimations().forEach((x) => x.cancel());
      a.animate([{ opacity: 0.25, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
      lyBeam = null;
    } else {
      const path = at.text ? beamLine(at.text) : null;
      lyBeam = path && { path, t0: now };
      // Trace the next line while there is time, so it appears on the beat without a hitch.
      if (at.next) (window.requestIdleCallback || setTimeout)(() => beamLine(at.next));
    }
  }
  return lyBeam;
}

// ---------------------------------------------------------------------------
// Shared links: #t=... (a whole template) or #look=... (display only). Applied once, then the address is cleaned up.

function applySharedLink() {
  const hsh = location.hash;
  const isT = hsh.startsWith('#t='), isLook = hsh.startsWith('#look=');
  if (!isT && !isLook) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (isT) {
    const setup = decodeSetup(hsh.slice(3));
    if (setup) {
      applyTemplate(setup);
      toast('Applied a shared template. Controls → Saved to keep it.', { timeout: 5000 });
    } else toast('That template link is damaged.', { kind: 'error' });
  } else {
    const look = decodeLook(hsh.slice(6));
    if (look) {
      applyLook(look);
      toast('Applied a shared look. Controls → Saved to keep it.', { timeout: 5000 });
    }
  }
}

// ---------------------------------------------------------------------------
// Boot

async function boot() {
  hydrateIcons();
  knobs = buildKnobs($('#knobs-body'), { getAlbumTint: () => albumTint, sampleRate: () => buf.sampleRate, onResetView: resetView, show, music: pinnable, pin });
  if (settings.autoShow) show.start(nowS());
  applyFilters();
  body.classList.toggle('no-readout', !settings.readout);
  applySharedLink();
  addEventListener('hashchange', applySharedLink);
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
  restoreSource();
  wake();
}

// Test hook for headless verification: /?debug exposes internals.
if (new URLSearchParams(location.search).has('debug'))
  window.__phosphor = { settings, set, setMode, autoOnTrack, account, remote, clip, lyrics, show, lyricPath, get autoState() { return autoState; }, prefs, audio, player, cover, engine, buf, getArtPath, textPath, player, showArt: async (url) => cover.show(await getArtPath(url), nowS()) };

boot();
