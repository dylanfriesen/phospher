// The controls panel: an instrument front panel with tabs, rotary knobs and lit buttons.

import {
  settings, set, onChange, DEFAULTS, TINTS, MODES, resetSettings,
  PRESETS, LOOK_KEYS, applyLook, currentLook, encodeLook, userLooks, saveUserLooks,
  snapshot, applyTemplate, sameSetup, templates, saveTemplates, encodeSetup, sanitize, STARTERS,
} from './settings.js';
import { h, toast, clamp } from './util.js';
import { TIPS } from './tips.js';

const NS = 'http://www.w3.org/2000/svg';
const pct = (v) => `${Math.round(v * 100)}%`;
const div4 = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 4).toFixed(2)} div`;
const times = (v) => `×${v < 1 ? v.toFixed(2) : v.toFixed(v < 10 ? 2 : 1)}`;

/** What a phosphor colour looks like at moderate brightness, as CSS. */
export function tintCss(rgb, e = 1.1) {
  const c = rgb.map((v) => Math.round(255 * Math.pow(1 - Math.exp(-e * v * 1.9), 0.86)));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

// ---- value mappings ----------------------------------------------------------------------

function mapping(c) {
  if (c.map) return c.map;
  if (c.log) return { to: (v) => Math.log(v / c.min) / Math.log(c.max / c.min), from: (p) => c.min * Math.pow(c.max / c.min, p) };
  return { to: (v) => (v - c.min) / (c.max - c.min), from: (p) => c.min + p * (c.max - c.min) };
}

// Low-pass: the bottom of the knob is "off", then 200 Hz .. 20 kHz on a log scale.
const LOWPASS = {
  to: (v) => (v <= 0 ? 0 : 0.06 + 0.94 * (Math.log(v / 200) / Math.log(100))),
  from: (p) => (p < 0.03 ? 0 : Math.round(200 * Math.pow(100, clamp((p - 0.06) / 0.94, 0, 1)))),
};
const hz = (v) => (v <= 0 ? 'Off' : v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`);

// ---- controls ----------------------------------------------------------------------------

function svgEl(tag, attrs) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}
function pt(r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [28 + r * Math.cos(a), 28 + r * Math.sin(a)];
}
function arc(r, a0, a1) {
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [lo, hi] = a0 < a1 ? [a0, a1] : [a1, a0];
  const [x0, y0] = pt(r, lo), [x1, y1] = pt(r, hi);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
const A0 = -135, A1 = 135;

/** Attributes that give a control its tip at the foot of the panel (and to screen readers). */
const tipFor = (key, label) => ({ 'data-tip': key, 'data-name': label, 'aria-description': TIPS[key]?.text });

/** A rotary knob: drag (up or right), scroll, arrow keys (Shift = fine), double-click = reset. */
function knob(c) {
  const m = mapping(c);
  const svg = svgEl('svg', { viewBox: '0 0 56 56', class: 'rk-svg', 'aria-hidden': 'true' });
  for (let i = 0; i <= 10; i++) {
    const a = A0 + (i / 10) * (A1 - A0);
    const [x0, y0] = pt(25.5, a), [x1, y1] = pt(c.bipolar && i === 5 ? 28 : 27.2, a);
    svg.append(svgEl('line', { x1: x0, y1: y0, x2: x1, y2: y1, class: i === 5 && c.bipolar ? 'rk-tick zero' : 'rk-tick' }));
  }
  svg.append(svgEl('path', { d: arc(21, A0, A1), class: 'rk-track' }));
  const fill = svgEl('path', { class: 'rk-fill' });
  svg.append(fill);
  svg.append(svgEl('circle', { cx: 28, cy: 28, r: 15.5, class: 'rk-cap' }));
  const pointer = svgEl('line', { x1: 28, y1: 20.5, x2: 28, y2: 15, class: 'rk-ptr' });
  svg.append(pointer);
  const out = h('output', { class: 'rk-val' });
  const el = h('div', { class: 'rk', role: 'slider', tabindex: '0', 'aria-label': c.label, ...tipFor(c.key, c.label) }, svg, out, h('div', { class: 'rk-label', text: c.label }));

  const pos = () => clamp(m.to(settings[c.key]), 0, 1);
  const setPos = (p) => {
    let v = m.from(clamp(p, 0, 1));
    if (c.step) v = Math.round(v / c.step) * c.step;
    set(c.key, v);
  };
  const sync = () => {
    const p = pos(), v = settings[c.key];
    const ang = A0 + p * (A1 - A0);
    fill.setAttribute('d', c.bipolar ? arc(21, 0, ang) : arc(21, A0, ang));
    pointer.setAttribute('transform', `rotate(${ang.toFixed(1)} 28 28)`);
    const text = (c.fmt || String)(v);
    out.textContent = text;
    el.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    el.setAttribute('aria-valuetext', text);
    el.classList.toggle('changed', v !== DEFAULTS[c.key]);
  };

  let drag = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, p: pos() };
    el.classList.add('turning');
    el.focus();
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = e.shiftKey ? 700 : 170;
    setPos(drag.p + (drag.y - e.clientY + (e.clientX - drag.x)) / k);
  });
  const end = () => {
    drag = null;
    el.classList.remove('turning');
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    const cur = settings[c.key];
    const stepP = c.step ? Math.max(0.002, Math.abs(m.to(cur + c.step) - m.to(cur))) : e.shiftKey ? 0.005 : 0.025;
    setPos(pos() + (e.deltaY < 0 ? 1 : -1) * stepP);
  }, { passive: false });
  el.addEventListener('keydown', (e) => {
    const fine = e.shiftKey ? 0.004 : 0.02;
    const d = { ArrowUp: fine, ArrowRight: fine, ArrowDown: -fine, ArrowLeft: -fine, PageUp: 0.1, PageDown: -0.1 }[e.key];
    if (d != null) setPos(pos() + d);
    else if (e.key === 'Home') setPos(0);
    else if (e.key === 'End') setPos(1);
    else if (e.key === 'Delete' || e.key === 'Backspace') set(c.key, DEFAULTS[c.key]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('dblclick', () => set(c.key, DEFAULTS[c.key]));
  sync();
  return { key: c.key, el, sync };
}

/** A lit push button for an on/off setting. */
function lit(c) {
  const el = h('button', { class: 'hk', ...tipFor(c.key, c.label), onclick: () => set(c.key, !settings[c.key]) }, h('i', { class: 'hk-led' }), h('span', { text: c.label }));
  const sync = () => el.setAttribute('aria-pressed', String(!!settings[c.key]));
  sync();
  return { key: c.key, el, sync };
}

/** A segmented choice. */
function seg(c) {
  const box = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': c.label });
  for (const [v, text] of c.options) box.append(h('button', { 'data-v': String(v), role: 'radio', text, onclick: () => set(c.key, v) }));
  const sync = () => {
    for (const b of box.children) b.setAttribute('aria-checked', String(b.dataset.v === String(settings[c.key])));
  };
  sync();
  const el = h('div', { class: 'ctl', ...tipFor(c.key, c.label) }, h('div', { class: 'ctl-label', text: c.label }), box);
  return { key: c.key, el, sync };
}

function swatches(getAlbum) {
  const wrap = h('div', { class: 'tints', ...tipFor('tint', 'Phosphor') });
  for (const [id, t] of Object.entries(TINTS)) {
    const b = h('button', { class: 'swatch', 'data-tint': id, title: t.name, 'aria-label': t.name, onclick: () => set('tint', id) });
    if (t.rgb) b.style.setProperty('--sw', tintCss(t.rgb));
    wrap.append(b);
  }
  const sync = () => {
    for (const b of wrap.children) b.setAttribute('aria-pressed', String(b.dataset.tint === settings.tint));
    const a = getAlbum();
    wrap.querySelector('[data-tint="album"]')?.style.setProperty('--sw', a ? tintCss(a) : '#888');
  };
  sync();
  return { key: 'tint', el: wrap, sync };
}

const section = (title, ...kids) => h('section', { class: 'fp-sec' }, h('h3', { class: 'fp-h', text: title }), ...kids);
const grid = (...kids) => h('div', { class: 'fp-grid' }, ...kids);
const row = (...kids) => h('div', { class: 'fp-row' }, ...kids);
const stack = (...kids) => h('div', { class: 'fp-stack' }, ...kids);
const btns = (...kids) => h('div', { class: 'fp-btns' }, ...kids);
const tip = (text) => h('p', { class: 'fp-tip', text });

// The look a preset or saved look produces, as only its non-default values, for "is this the current one?".
const norm = (v) => JSON.stringify(Object.entries({ ...v }).filter(([k, x]) => x !== DEFAULTS[k]).sort());

// ---- pages ---------------------------------------------------------------------------------

const TABS = [
  ['display', 'Display'],
  ['channels', 'Channels'],
  ['time', 'Timebase'],
  ['mode', 'Mode'],
  ['looks', 'Saved'],
];

const when = (ts) => {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

async function copyLink(url, what) {
  try {
    await navigator.clipboard.writeText(url);
    toast(`Link copied. Opening it applies this ${what}.`, { timeout: 3000 });
  } catch {
    prompt('Copy this link:', url);
  }
}

export function buildKnobs(root, { getAlbumTint, sampleRate, onResetView, show, music, pin }) {
  let controls = [];
  let lastStarter = null; // prefill "Save" with the starter you last tried
  let tab = localStorage.getItem('phosphor.panelTab') || 'display';
  if (!TABS.some(([id]) => id === tab)) tab = 'display';
  const use = (ctl) => (controls.push(ctl), ctl.el);
  const K = (c) => use(knob(c));
  const L = (c) => use(lit(c));
  const S = (c) => use(seg(c));
  const timeFmt = (v) => (v < 1 ? `${Math.round(v * 1000)} µs` : `${v.toFixed(v < 10 ? 2 : 1)} ms`);

  const pages = {
    display: () => [
      section('Beam',
        grid(
          K({ key: 'intensity', label: 'Intensity', min: 0.2, max: 3, log: true, fmt: (v) => v.toFixed(2) }),
          K({ key: 'beam', label: 'Focus', min: 0.6, max: 4, log: true, fmt: (v) => `${v.toFixed(1)} px` }),
          K({ key: 'persistence', label: 'Persistence', min: 0, max: 1, fmt: pct }),
          K({ key: 'bloom', label: 'Glow', min: 0, max: 2.5, fmt: pct }),
          K({ key: 'afterglow', label: 'Afterglow', min: 0, max: 1, fmt: pct }),
          K({ key: 'velocity', label: 'Speed dim', min: 0, max: 1, fmt: pct })),
        S({ key: 'smooth', label: 'Smoothing', options: [[1, 'Off'], [2, '2×'], [4, '4×'], [8, '8×']] })),
      section('Phosphor', use(swatches(getAlbumTint))),
      section('Graticule',
        row(K({ key: 'graticule', label: 'Illum.', min: 0, max: 1, fmt: pct }),
          stack(
            S({ key: 'gratStyle', label: 'Style', options: [['full', 'Grid'], ['cross', 'Cross'], ['frame', 'Frame'], ['off', 'Off']] }),
            btns(L({ key: 'readout', label: 'Readouts' }), L({ key: 'curve', label: 'CRT curve' }))))),
      section('Clips (V)', row(btns(L({ key: 'clips', label: 'Keep last 15 s' })), tip('Press V to save them as a video.'))),
      section('Ultrawide', S({ key: 'ultraLayout', label: 'On 21:9 and wider', options: [['wide', 'Wide grid'], ['three', 'Three screens'], ['off', 'Off']] })),
    ],

    channels: () => {
      const ch = (n, name) => h('div', { class: `fp-ch ch${n}` },
        h('div', { class: 'fp-ch-head' }, h('b', { text: `CH${n}` }), h('span', { text: name })),
        grid(
          K({ key: `ch${n}Gain`, label: 'Gain', min: 0.1, max: 10, log: true, fmt: times }),
          K({ key: `ch${n}Pos`, label: 'Position', min: -1, max: 1, bipolar: true, fmt: div4 }),
          h('div', { class: 'fp-cell' }, L({ key: `ch${n}Inv`, label: 'Invert' }))));
      return [
        ch(1, 'X · Left'),
        ch(2, 'Y · Right'),
        section('Input',
          row(K({ key: 'gain', label: 'Range', min: 0.25, max: 4, log: true, fmt: times }),
            K({ key: 'lowpass', label: 'Low-pass', map: LOWPASS, fmt: hz }),
            stack(S({ key: 'coupling', label: 'Coupling', options: [['dc', 'DC'], ['ac', 'AC']] }),
              btns(L({ key: 'autoGain', label: 'Auto range' }), L({ key: 'swapXY', label: 'Swap X↔Y' }))))),
        section('Sync', row(K({ key: 'delay', label: 'Delay', min: 0, max: 500, step: 5, fmt: (v) => `${Math.round(v)} ms` }), tip('If the picture moves before you hear the beat, turn this up until they line up.'))),
        section('Screen',
          row(K({ key: 'rotation', label: 'Rotation', min: -180, max: 180, bipolar: true, step: 1, fmt: (v) => `${Math.round(v)}°` }),
            K({ key: 'spin', label: 'Spin', min: -1, max: 1, bipolar: true, fmt: (v) => (Math.abs(v) < 0.02 ? 'Off' : `${v > 0 ? '↺' : '↻'} ${Math.round(Math.abs(v) * 100)}%`) }),
            K({ key: 'zoom', label: 'Zoom', min: 0.25, max: 4, log: true, fmt: times }),
            h('div', { class: 'fp-cell' }, h('button', { class: 'btn ghost sm', text: 'Center', onclick: onResetView, title: 'Reset position, zoom and rotation' })))),
        tip('On the screen: scroll to zoom, drag to move, Shift-drag to rotate, double-click to reset.'),
      ];
    },

    time: () => [
      section('Horizontal',
        row(K({ key: 'timeDiv', label: 'Time/div', min: 0.05, max: 20, log: true, fmt: timeFmt }),
          K({ key: 'hPos', label: 'Position', min: -1, max: 1, bipolar: true, fmt: (v) => `${Math.round(v * 50)}%` }),
          stack(btns(L({ key: 'mag10', label: '×10 mag' }), L({ key: 'dual', label: 'Dual trace' }))))),
      section('Trigger',
        row(K({ key: 'trigLevel', label: 'Level', min: -1, max: 1, bipolar: true, fmt: div4 }),
          stack(
            S({ key: 'trigSource', label: 'Source', options: [['mid', 'Mid'], ['l', 'CH1'], ['r', 'CH2']] }),
            S({ key: 'trigSlope', label: 'Slope', options: [['rise', '↗ Rise'], ['fall', '↘ Fall']] }),
            S({ key: 'trigMode', label: 'Mode', options: [['auto', 'Auto'], ['normal', 'Normal']] })))),
      section('Polar', S({ key: 'echoMode', label: 'Echo rings', options: [['hits', 'On hits'], ['steady', 'Steady']] }), row(K({ key: 'speed', label: 'Speed', min: 0, max: 1, fmt: pct }), K({ key: 'symmetry', label: 'Symmetry', min: 1, max: 8, step: 1, fmt: (v) => `${Math.round(v)}×` }), K({ key: 'echo', label: 'Echo', min: 0, max: 1, fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off') }), K({ key: 'reach', label: 'Reach', min: 0, max: 1, fmt: pct }), K({ key: 'hitSense', label: 'Hit sense', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%` }), K({ key: 'drop', label: 'Drop', min: 0, max: 1, fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off') }))),
      tip('The timebase drives Sweep; Polar uses the same window and trigger.'),
    ],

    mode: () => {
      const mode = MODES.find((x) => x.id === settings.mode);
      const per = {
        xy: () => [btns(L({ key: 'rotate', label: 'Goniometer (M/S)' }))],
        phase: () => [row(K({ key: 'tau', label: 'Delay', min: 1, max: 480, log: true, step: 1, fmt: (v) => `${((v / sampleRate()) * 1000).toFixed(2)} ms` }))],
        sweep: () => [tip('Time/div, trigger and dual trace are on the Timebase tab.')],
        polar: () => [S({ key: 'echoMode', label: 'Echo rings', options: [['hits', 'On hits'], ['steady', 'Steady']] }), row(K({ key: 'speed', label: 'Speed', min: 0, max: 1, fmt: pct }), K({ key: 'symmetry', label: 'Symmetry', min: 1, max: 8, step: 1, fmt: (v) => `${Math.round(v)}×` }), K({ key: 'echo', label: 'Echo', min: 0, max: 1, fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off') }), K({ key: 'reach', label: 'Reach', min: 0, max: 1, fmt: pct }), K({ key: 'hitSense', label: 'Hit sense', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%` }), K({ key: 'drop', label: 'Drop', min: 0, max: 1, fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off') }), K({ key: 'timeDiv', label: 'Window', min: 0.3, max: 20, log: true, fmt: (v) => `${(v * 10).toFixed(v < 1 ? 1 : 0)} ms` })), btns(L({ key: 'dropColor', label: 'Drop colour' }))],
        spectrum: () => [
          S({ key: 'specStyle', label: 'Style', options: [['bars', 'Bars'], ['line', 'Line'], ['ring', 'Ring']] }),
          grid(
            K({ key: 'specBars', label: 'Bands', min: 12, max: 128, step: 1, fmt: (v) => String(Math.round(v)) }),
            K({ key: 'specFall', label: 'Fall', min: 0, max: 1, fmt: pct })),
          btns(L({ key: 'specPeaks', label: 'Peaks' })),
        ],
        tunnel: () => [
          grid(
            K({ key: 'tunSpeed', label: 'Flight', min: 0, max: 1, fmt: pct }),
            K({ key: 'tunRings', label: 'Rings', min: 6, max: 40, step: 1, fmt: (v) => String(Math.round(v)) }),
            K({ key: 'tunTwist', label: 'Twist', min: 0, max: 1, fmt: (v) => (Math.abs(v - 0.5) < 0.01 ? 'Off' : `${v > 0.5 ? '+' : '−'}${Math.round(Math.abs(v - 0.5) * 200)}%`) }),
            K({ key: 'timeDiv', label: 'Window', min: 0.3, max: 20, log: true, fmt: (v) => `${(v * 10).toFixed(v < 1 ? 1 : 0)} ms` })),
        ],
        cover: () => [
          S({ key: 'coverStyle', label: 'Style (C)', options: [['lines', 'Lines'], ['spiral', 'Spiral scan']] }),
          grid(
            K({ key: 'detail', label: 'Detail', min: 0.1, max: 1, fmt: pct }),
            K({ key: 'wobble', label: 'Wobble', min: 0, max: 1, fmt: pct }),
            K({ key: 'pulse', label: 'Pulse', min: 0, max: 1, fmt: pct })),
          btns(L({ key: 'titleCards', label: 'Title cards' })),
        ],
      };
      return [
        section(`${mode.label} mode`, tip(mode.hint), ...per[settings.mode]()),
        section('Lyrics (Y)',
          row(K({ key: 'lyricShift', label: 'Timing', min: -5, max: 5, bipolar: true, step: 0.1, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} s` }),
            stack(S({ key: 'lyrics', label: 'Show words', options: [['off', 'Off'], ['line', 'Below'], ['beam', 'Beam']] })))),
        section('Choosing modes',
          btns(L({ key: 'autoPick', label: 'Auto mode' })),
          tip('Off: the mode you pick stays put. On: each new song switches to XY (wide stereo) or Phase (mostly mono), unless you picked a mode for that song or artist before.')),
      ];
    },

    looks: () => {
      const now = norm(currentLook());
      const cards = PRESETS.map((p) => {
        const el = h('button', { class: `look${norm(p.values) === now ? ' on' : ''}`, onclick: () => applyLook(p.values) },
          h('span', { class: 'look-dot' }), h('b', { text: p.name }), h('span', { text: p.desc }));
        el.querySelector('.look-dot').style.setProperty('--sw', tintCss(TINTS[p.values.tint || DEFAULTS.tint]?.rgb || TINTS.p31.rgb));
        return el;
      });
      const name = h('input', { type: 'text', placeholder: 'Name this look', maxlength: '40', 'aria-label': 'Look name' });
      const save = () => {
        const n = name.value.trim();
        if (!n) return name.focus();
        const list = userLooks().filter((x) => x.name !== n);
        list.unshift({ name: n, values: currentLook() });
        saveUserLooks(list);
        toast(`Saved “${n}”`, { timeout: 2000 });
        render();
      };
      name.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') save();
      });
      const mine = userLooks();

      // Templates: the whole scope setup.
      const list = templates();
      const cur = snapshot();
      const tname = h('input', { type: 'text', placeholder: 'Name this setup', maxlength: '40', 'aria-label': 'Template name' });
      const saveTpl = () => {
        const n = tname.value.trim();
        if (!n) return tname.focus();
        const all = templates();
        const i = all.findIndex((t) => t.name === n);
        const entry = { name: n, values: snapshot(), saved: Date.now() };
        if (i >= 0) all[i] = entry;
        else all.push(entry);
        saveTemplates(all);
        toast(i >= 0 ? `Updated “${n}”` : `Saved “${n}”${all.length <= 9 ? `: Shift+${all.length} applies it` : ''}`, { timeout: 2600 });
        render();
      };
      tname.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') saveTpl();
      });
      const act = (label, title, fn, cls = '') => h('button', { class: `tpl-act ${cls}`, title, 'aria-label': title, text: label, onclick: (e) => (e.stopPropagation(), fn()) });
      const star = (ref, name) => {
        const on = show.starred(ref);
        return act(on ? '★' : '☆', on ? `Take “${name}” out of Auto show` : `Add “${name}” to Auto show`, () => (show.star(ref), render()), on ? 'star on' : 'star');
      };
      const rows = list.map((t, i) => {
        const on = sameSetup(cur, t.values);
        const modeName = MODES.find((m) => m.id === (t.values.mode || DEFAULTS.mode))?.label || '';
        return h('div', { class: `tpl${on ? ' on' : ''}`, role: 'button', tabindex: '0', title: `Apply “${t.name}”`,
          onclick: () => {
            applyTemplate(t.values);
            toast(`Applied “${t.name}”`, { timeout: 1600 });
          },
          onkeydown: (e) => e.key === 'Enter' && e.currentTarget.click() },
        h('span', { class: 'tpl-key', text: i < 9 ? String(i + 1) : '' }),
        h('div', { class: 'tpl-meta' }, h('b', { text: t.name }), h('span', { text: [modeName, when(t.saved)].filter(Boolean).join(' · ') })),
        star(`t:${t.name}`, t.name),
        h('div', { class: 'tpl-acts' },
          act('↻', 'Update with the current settings', () => {
            const all = templates();
            all[i] = { ...all[i], values: snapshot(), saved: Date.now() };
            saveTemplates(all);
            toast(`Updated “${t.name}”`, { timeout: 1600 });
            render();
          }),
          act('✎', 'Rename', () => {
            const n = prompt('Rename template', t.name)?.trim();
            if (!n || n === t.name) return;
            const all = templates().filter((x, j) => j === i || x.name !== n);
            const k = all.findIndex((x) => x.name === t.name);
            all[k] = { ...all[k], name: n.slice(0, 40) };
            saveTemplates(all);
            show.renamed(`t:${t.name}`, `t:${n.slice(0, 40)}`);
            render();
          }),
          act('⧉', 'Copy a link to this template', () => copyLink(`${location.origin}/#t=${encodeSetup(t.values)}`, 'template')),
          act('↑', 'Move up', () => {
            if (!i) return;
            const all = templates();
            [all[i - 1], all[i]] = [all[i], all[i - 1]];
            saveTemplates(all);
            render();
          }),
          act('×', 'Delete', () => {
            if (!confirm(`Delete the template “${t.name}”?`)) return;
            saveTemplates(templates().filter((_, j) => j !== i));
            render();
          }, 'danger')));
      });
      const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
      fileIn.addEventListener('change', async () => {
        const f = fileIn.files?.[0];
        fileIn.value = '';
        if (!f) return;
        try {
          const data = JSON.parse(await f.text());
          const incoming = (Array.isArray(data) ? data : data?.templates || [])
            .filter((t) => t && typeof t.name === 'string' && t.values && typeof t.values === 'object')
            .map((t) => ({ name: t.name.slice(0, 40), values: sanitize(t.values), saved: Number(t.saved) || Date.now() }));
          if (!incoming.length) throw new Error('no templates in that file');
          const all = templates().filter((t) => !incoming.some((x) => x.name === t.name));
          saveTemplates([...all, ...incoming]);
          toast(`Imported ${incoming.length} template${incoming.length === 1 ? '' : 's'}`, { timeout: 2400 });
          render();
        } catch (e) {
          toast(`Import failed: ${e.message}`, { kind: 'error' });
        }
      });
      const exportAll = () => {
        const blob = new Blob([JSON.stringify({ format: 'phosphor-templates', version: 1, templates: templates() }, null, 1)], { type: 'application/json' });
        const a = h('a', { href: URL.createObjectURL(blob), download: 'phosphor-templates.json' });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      };

      const starters = STARTERS.map((t) => {
        const el = h('div', { role: 'button', tabindex: '0', onkeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && e.currentTarget.click(), class: `starter${sameSetup(cur, t.values) ? ' on' : ''}`, title: `Apply “${t.name}”`,
          onclick: () => {
            applyTemplate(t.values);
            lastStarter = t.name;
            toast(`${t.name}. Save it under Templates to keep a copy you can change.`, { timeout: 3200 });
          } },
        h('span', { class: 'starter-top' }, h('span', { class: 'look-dot' }), h('b', { text: t.name }), star(`s:${t.id}`, t.name)),
        h('span', { class: 'starter-tag', text: t.tag }),
        h('span', { class: 'starter-desc', text: t.desc }));
        const rgb = t.values.tint === 'album' ? getAlbumTint() || [1, 0.55, 0.3] : TINTS[t.values.tint || DEFAULTS.tint]?.rgb || TINTS.p31.rgb;
        el.querySelector('.look-dot').style.setProperty('--sw', tintCss(rgb));
        return el;
      });
      if (lastStarter && list.every((x) => x.name !== lastStarter)) tname.value = lastStarter;

      // Templates that come on by themselves.
      const cap = (s) => s[0].toUpperCase() + s.slice(1);
      const picker = (item) => {
        const has = show.pins[item.uri]?.ref || '';
        const opt = (ref, text) => h('option', { value: ref, text, selected: ref === has });
        const sel = h('select', { class: 'fp-select', 'aria-label': `Template for this ${item.kind}`, onchange: (e) => (pin(item, e.target.value), render()) },
          opt('', 'None'),
          list.length ? h('optgroup', { label: 'Your templates' }, ...list.map((t) => opt(`t:${t.name}`, t.name))) : null,
          h('optgroup', { label: 'Starters' }, ...STARTERS.map((t) => opt(`s:${t.id}`, t.name))));
        return h('label', { class: 'pin-row' }, h('span', {}, h('b', { text: `This ${item.kind}` }), h('i', { text: item.name })), sel);
      };
      const playing = music();
      const pins = Object.entries(show.pins).reverse();
      const pinned = pins.length ? h('details', { class: 'pin-list' }, h('summary', { text: `${pins.length} song${pins.length === 1 ? '' : 's'} and lists with a template` }),
        ...pins.map(([uri, p]) => h('div', { class: 'pin-item' }, h('span', { text: p.name || cap(p.kind) }), h('i', { text: p.ref.startsWith('s:') ? STARTERS.find((s) => s.id === p.ref.slice(2))?.name || '' : p.ref.slice(2) }),
          act('×', `Forget the template for ${p.name || 'this'}`, () => (pin({ uri }, ''), render()), 'danger')))) : null;

      return [
        section('Auto show (T)',
          h('div', { class: 'show-row' }, L({ key: 'autoShow', label: 'Auto show' }),
            h('label', {}, 'Every ', h('select', { class: 'fp-select', 'aria-label': 'How long each template stays up', onchange: (e) => set('showEvery', Number(e.target.value)) },
              ...[[15, '15 s'], [30, '30 s'], [45, '45 s'], [90, '1½ min'], [180, '3 min']].map(([v, text]) => h('option', { value: v, text, selected: v === settings.showEvery }))))),
          tip(`Moves through your starred ★ templates on drops, big beats and new songs. ${show.stars.length} starred. Turning it off brings your own setup back.`)),
        section('Goes with the music',
          ...(playing.length ? playing.map(picker) : [tip('Play something, then choose a template for that song or playlist.')]),
          pinned,
          playing.length ? tip('It comes on whenever that plays. Your own setup returns afterwards.') : null),
        section('Templates',
          tip('A template is the whole scope setup: the mode and every control on every tab.'),
          h('div', { class: 'fp-save' }, tname, h('button', { class: 'btn sm primary', text: 'Save', onclick: saveTpl })),
          rows.length ? h('div', { class: 'tpls' }, ...rows) : tip('Nothing saved yet. Adjust the scope, name it, press Save.'),
          btns(
            h('button', { class: 'btn ghost sm', text: 'Export…', onclick: exportAll, disabled: !list.length }),
            h('button', { class: 'btn ghost sm', text: 'Import…', onclick: () => fileIn.click() }),
            fileIn)),
        section('Starter templates', tip('Whole setups tuned for a kind of music. Click to try one.'), h('div', { class: 'starters' }, ...starters)),
        section('Presets', tip('These change only the display, not the mode or signal settings.'), h('div', { class: 'looks' }, ...cards)),
        section('Your looks',
          h('div', { class: 'fp-save' }, name, h('button', { class: 'btn sm', text: 'Save', onclick: save })),
          mine.length
            ? h('div', { class: 'mine' }, ...mine.map((l) => h('div', { class: `mine-row${norm(l.values) === now ? ' on' : ''}` },
              h('button', { class: 'mine-name', text: l.name, onclick: () => applyLook(l.values) }),
              h('button', {
                class: 'icon-btn sm', title: 'Delete', 'aria-label': `Delete ${l.name}`, text: '×',
                onclick: () => {
                  saveUserLooks(userLooks().filter((x) => x.name !== l.name));
                  render();
                },
              }))))
            : tip('A look keeps the display settings: beam, glow, colour, graticule.')),
        section('Share',
          btns(
            h('button', { class: 'btn sm', text: 'Copy link to this look', onclick: () => copyLink(`${location.origin}/#look=${encodeLook()}`, 'look') }),
            h('button', { class: 'btn ghost sm', text: 'Reset everything', onclick: resetSettings }))),
      ];
    },
  };

  const tabs = h('div', { class: 'fp-tabs', role: 'tablist' });
  const page = h('div', { class: 'fp-page' });
  const help = h('div', { class: 'fp-help' });
  let helpKey = null;
  /** Explain the control `el`, or how the dials work when there is none. */
  function explain(el) {
    const key = el?.dataset.tip || null;
    if (key === helpKey && help.firstChild) return;
    helpKey = key;
    for (const x of page.querySelectorAll('.tipped')) x.classList.remove('tipped');
    if (!key) {
      help.replaceChildren(h('b', { text: 'What does it do?' }), h('p', { text: 'Point at any control to find out. Drag a dial or scroll to turn it, double-click to reset it.' }));
      return;
    }
    el.classList.add('tipped');
    const { text, modes } = TIPS[key];
    const names = modes?.map((id) => MODES.find((m) => m.id === id).label);
    help.replaceChildren(
      h('b', { text: el.dataset.name }, names && h('span', { class: modes.includes(settings.mode) ? '' : 'other', text: `Only in ${names.join(', ')}` })),
      h('p', { text }));
  }
  const tipped = (e) => e.target.closest?.('[data-tip]');
  // Between two controls the last tip stays, so it doesn't flicker as the pointer moves across.
  for (const type of ['pointerover', 'pointerdown', 'focusin']) page.addEventListener(type, (e) => tipped(e) && explain(tipped(e)));
  // Lifting a finger also "leaves": keep the tip up so it can be read.
  root.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && explain(null));
  function render() {
    controls = [];
    tabs.replaceChildren(...TABS.map(([id, label]) => h('button', {
      role: 'tab', 'aria-selected': String(id === tab), text: label,
      onclick: () => {
        tab = id;
        localStorage.setItem('phosphor.panelTab', id);
        render();
      },
    })));
    const top = page.scrollTop;
    page.replaceChildren(...pages[tab]());
    page.scrollTop = top;
    help.hidden = tab === 'looks'; // nothing to turn there
    helpKey = null;
    help.replaceChildren();
    explain(null);
  }
  root.replaceChildren(tabs, page, help);
  render();

  let looksTimer = 0;
  onChange((key) => {
    if (key === 'mode') {
      if (tab === 'mode') return render();
      const el = helpKey && page.querySelector(`[data-tip="${helpKey}"]`);
      helpKey = null;
      return explain(el); // the "Only in" note depends on the mode
    }
    for (const c of controls) if (c.key === key) c.sync();
    if (tab === 'looks') {
      clearTimeout(looksTimer);
      looksTimer = setTimeout(render, 120);
    }
  });
  return {
    refreshTints: () => controls.filter((c) => c.key === 'tint').forEach((c) => c.sync()),
    refreshMusic: () => tab === 'looks' && !root.contains(document.activeElement?.closest?.('input, select')) && render(),
    show: (id) => {
      tab = id;
      render();
    },
  };
}
