// The phone's side of the remote. It only talks to the screen, through the small server.

import { hydrateIcons, setIcon } from './icons.js';
import { h, debounce } from './util.js';

const $ = (s) => document.querySelector(s);
const KEY = 'phosphor.remoteKey';
const fromLink = location.hash.slice(1);
if (fromLink) {
  localStorage.setItem(KEY, fromLink);
  history.replaceState(null, '', location.pathname); // keep the key out of the address bar and the history
}
const key = fromLink || localStorage.getItem(KEY) || '';

const pct = (v) => `${Math.round(v * 100)}%`;
// [setting, label, lowest, highest, how to show it, only in these modes]
const DIALS = [
  ['speed', 'Speed', 0, 1, pct, ['polar']],
  ['symmetry', 'Symmetry', 1, 8, (v) => `${v}×`, ['polar'], 1],
  ['echo', 'Echo', 0, 1, pct, ['polar']],
  ['reach', 'Reach', 0, 1, pct, ['polar']],
  ['drop', 'Drop', 0, 1, pct, ['polar']],
  ['tunSpeed', 'Flight', 0, 1, pct, ['tunnel']],
  ['tunRings', 'Rings', 6, 40, String, ['tunnel'], 1],
  ['specBars', 'Bands', 12, 128, String, ['spectrum'], 1],
  ['detail', 'Detail', 0.1, 1, pct, ['cover']],
  ['gain', 'Size', 0.25, 4, (v) => `×${v.toFixed(1)}`],
  ['zoom', 'Zoom', 0.25, 4, (v) => `×${v.toFixed(1)}`],
  ['rotation', 'Rotation', -180, 180, (v) => `${Math.round(v)}°`, null, 1],
  ['spin', 'Spin', -1, 1, pct],
  ['intensity', 'Brightness', 0.2, 3, (v) => v.toFixed(1)],
  ['persistence', 'Trails', 0, 1, pct],
  ['bloom', 'Glow', 0, 2.5, pct],
];

const state = { settings: {} };
let on = false;

async function send(msg) {
  const r = await fetch('/api/remote/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: key, msg }) }).catch(() => null);
  if (!r?.ok) status(false);
}
/** Dragging a slider makes many values: send the latest a few times a second. */
function steady(fn, ms = 70) {
  let timer = 0, latest;
  return (v) => {
    latest = v;
    timer ||= setTimeout(() => ((timer = 0), fn(latest)), ms);
  };
}

function status(up, why) {
  on = up;
  $('#r-led').classList.toggle('on', up);
  $('#r-status').textContent = up ? 'Connected' : 'Waiting for the screen';
  $('#r-main').hidden = !up && !state.modes;
  $('#r-main').style.opacity = up ? '' : '0.4';
  $('#r-gone').hidden = !!state.modes || up;
  $('#r-gone').textContent = why || 'Open Phosphor on the screen you want to control.';
}

let held = null; // the slider under your finger must not jump
function draw(part) {
  if ('track' in part) {
    const t = state.track;
    $('#r-title').textContent = t?.name || 'Nothing playing';
    $('#r-artist').textContent = t?.artists || '';
    $('#r-art').hidden = !t?.art;
    if (t?.art) $('#r-art').src = t.art;
  }
  if ('paused' in part) {
    setIcon($('#r-play'), state.paused ? 'play' : 'pause');
    $('#r-play').setAttribute('aria-label', state.paused ? 'Play' : 'Pause');
  }
  if ('volume' in part && held !== $('#r-vol')) {
    $('#r-vol').value = Math.round(state.volume * 100);
    fill($('#r-vol'));
  }
  if (part.tint) document.documentElement.style.setProperty('--phos', `rgb(${state.tint.map((v) => Math.round(v * 0.8 + 51)).join(' ')})`);
  if (part.templates) $('#r-templates').replaceChildren(...state.templates.map((t) => h('button', { text: t.name, onclick: (e) => {
    for (const b of $('#r-templates').children) b.classList.toggle('on', b === e.currentTarget);
    send({ do: 'template', ref: t.ref });
  } })));
  if (part.modes || part.settings) dials();
  if (part.results) results(part.results);
}

let drawnFor = '';
function dials() {
  const s = state.settings;
  $('#r-modes').replaceChildren(...(state.modes || []).map((m) => h('button', { class: m.id === s.mode ? 'on' : '', text: m.label, onclick: () => send({ do: 'set', k: 'mode', v: m.id }) })));
  const box = $('#r-dials');
  if (drawnFor !== s.mode) {
    drawnFor = s.mode;
    const toggle = (k, label, value) => h('button', { 'data-k': k, text: label, onclick: () => send({ do: 'set', k, v: value(state.settings[k]) }) });
    box.replaceChildren(
      ...DIALS.filter((d) => !d[5] || d[5].includes(s.mode)).map(([k, label, lo, hi, , , step]) => {
        const push = steady((v) => send({ do: 'set', k, v }));
        const inp = h('input', { type: 'range', min: String(lo), max: String(hi), step: String(step || (hi - lo) / 200), 'data-k': k });
        inp.addEventListener('input', () => {
          show(inp);
          push(Number(inp.value));
        });
        return h('label', { class: 'r-slide' }, h('span', { text: label }), inp, h('output', {}));
      }),
      h('div', { class: 'r-toggles' }, toggle('autoShow', 'Auto show', (v) => !v), toggle('lyrics', 'Lyrics', (v) => (v === 'off' ? 'line' : 'off'))));
  }
  for (const i of box.querySelectorAll('input')) {
    if (i !== held) i.value = s[i.dataset.k];
    show(i);
  }
  for (const b of box.querySelectorAll('.r-toggles button')) b.classList.toggle('on', !!s[b.dataset.k] && s[b.dataset.k] !== 'off');
}
const fill = (inp) => inp.style.setProperty('--p', `${((inp.value - inp.min) / (inp.max - inp.min)) * 100}%`);
function show(inp) {
  fill(inp);
  inp.nextElementSibling.textContent = DIALS.find((d) => d[0] === inp.dataset.k)[4](Number(inp.value));
}

function results({ items, error }) {
  const note = (text) => h('p', { class: 'r-note', text });
  if (error) return $('#r-results').replaceChildren(note(error));
  $('#r-results').replaceChildren(...(items.length ? items.map((it, i) => h('button', { class: 'r-row', onclick: () => send({ do: 'play', uri: it.uri, then: items.slice(i + 1).map((x) => x.uri).filter((u) => u.startsWith('spotify:track:')) }) },
    it.art ? h('img', { src: it.art, alt: '' }) : h('div', { class: 'ph' }), h('div', {}, h('b', { text: it.name }), h('span', { text: it.sub }))))
    : [note('Nothing found.')]));
}

hydrateIcons();
$('#r-play').addEventListener('click', () => send({ do: 'toggle' }));
$('#r-next').addEventListener('click', () => send({ do: 'next' }));
$('#r-prev').addEventListener('click', () => send({ do: 'prev' }));
const volume = steady((v) => send({ do: 'volume', v }), 200);
$('#r-vol').addEventListener('input', (e) => (fill(e.target), volume(Number(e.target.value) / 100)));
document.addEventListener('pointerdown', (e) => (held = e.target.matches('input[type=range]') ? e.target : null));
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => setTimeout(() => (held = null), 400));
for (const b of document.querySelectorAll('.r-tabs button')) b.addEventListener('click', () => {
  for (const x of document.querySelectorAll('.r-tabs button')) x.setAttribute('aria-selected', String(x === b));
  for (const s of document.querySelectorAll('[data-for]')) s.hidden = s.dataset.for !== b.dataset.page;
  if (b.dataset.page === 'songs' && !$('#r-results').childElementCount) state.account ? send({ do: 'search', q: '' }) : results({ error: 'Connect Spotify on the screen to choose songs here.' });
});
const find = () => send({ do: 'search', q: $('#r-search input').value });
$('#r-search input').addEventListener('input', debounce(find, 700));
$('#r-search').addEventListener('submit', (e) => {
  e.preventDefault();
  document.activeElement.blur();
});

if (!key) status(false, 'Scan the code on your Phosphor screen to connect this phone.');
else {
  let line = null;
  const connect = () => {
    line?.close();
    line = new EventSource(`/api/remote/stream?role=phone&k=${encodeURIComponent(key)}`);
    line.addEventListener('screen', (e) => status(JSON.parse(e.data).on));
    line.addEventListener('state', (e) => {
      const part = JSON.parse(e.data);
      Object.assign(state, part);
      if (!on || $('#r-main').hidden) status(true);
      draw(part);
    });
    line.addEventListener('error', () => {
      status(false, line.readyState === EventSource.CLOSED ? 'This link does not work any more. Scan the code on your screen again.' : 'Reconnecting…');
    });
  };
  status(false);
  connect();
  // Phones cut the line while locked.
  document.addEventListener('visibilitychange', () => !document.hidden && (line.readyState !== EventSource.OPEN || !on) && connect());
}
