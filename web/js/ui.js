// The controls panel: an instrument front panel with tabs, rotary knobs and lit buttons.

import {
  settings, set, onChange, DEFAULTS, TINTS, MODES, resetSettings,
  PRESETS, LOOK_KEYS, applyLook, currentLook, encodeLook, userLooks, saveUserLooks,
} from './settings.js';
import { h, toast, clamp } from './util.js';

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
  const el = h('div', { class: 'rk', role: 'slider', tabindex: '0', 'aria-label': c.label, title: c.tip || '' }, svg, out, h('div', { class: 'rk-label', text: c.label }));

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
  const el = h('button', { class: 'hk', title: c.tip || '', onclick: () => set(c.key, !settings[c.key]) }, h('i', { class: 'hk-led' }), h('span', { text: c.label }));
  const sync = () => el.setAttribute('aria-pressed', String(!!settings[c.key]));
  sync();
  return { key: c.key, el, sync };
}

/** A segmented choice. */
function seg(c) {
  const box = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': c.label });
  for (const [v, text, tip] of c.options) box.append(h('button', { 'data-v': String(v), role: 'radio', text, title: tip || '', onclick: () => set(c.key, v) }));
  const sync = () => {
    for (const b of box.children) b.setAttribute('aria-checked', String(b.dataset.v === String(settings[c.key])));
  };
  sync();
  const el = h('div', { class: 'ctl' }, h('div', { class: 'ctl-label', text: c.label }), box);
  return { key: c.key, el, sync };
}

function swatches(getAlbum) {
  const wrap = h('div', { class: 'tints' });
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
  ['looks', 'Looks'],
];

export function buildKnobs(root, { getAlbumTint, sampleRate, onResetView }) {
  let controls = [];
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
          K({ key: 'beam', label: 'Focus', min: 0.6, max: 4, log: true, fmt: (v) => `${v.toFixed(1)} px`, tip: 'Beam width' }),
          K({ key: 'persistence', label: 'Persistence', min: 0, max: 1, fmt: pct, tip: 'How long the phosphor keeps glowing' }),
          K({ key: 'bloom', label: 'Glow', min: 0, max: 2.5, fmt: pct }),
          K({ key: 'afterglow', label: 'Afterglow', min: 0, max: 1, fmt: pct, tip: 'A P7-style blue-white flash at the beam head' }),
          K({ key: 'velocity', label: 'Speed dim', min: 0, max: 1, fmt: pct, tip: '100%: fast moves fade like a real beam. 0%: even brightness' })),
        S({ key: 'smooth', label: 'Smoothing', options: [[1, 'Off'], [2, '2×'], [4, '4×'], [8, '8×']] })),
      section('Phosphor', use(swatches(getAlbumTint))),
      section('Graticule',
        row(K({ key: 'graticule', label: 'Illum.', min: 0, max: 1, fmt: pct, tip: 'Graticule brightness' }),
          stack(
            S({ key: 'gratStyle', label: 'Style', options: [['full', 'Grid'], ['cross', 'Cross'], ['frame', 'Frame'], ['off', 'Off']] }),
            btns(L({ key: 'readout', label: 'Readouts', tip: 'Gains, timebase and trigger printed on the screen' }), L({ key: 'curve', label: 'CRT curve' }))))),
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
          row(K({ key: 'gain', label: 'Range', min: 0.25, max: 4, log: true, fmt: times, tip: 'Overall gain, on top of auto range' }),
            K({ key: 'lowpass', label: 'Low-pass', map: LOWPASS, fmt: hz, tip: 'Removes fuzz above this frequency' }),
            stack(S({ key: 'coupling', label: 'Coupling', options: [['dc', 'DC'], ['ac', 'AC', 'Remove DC offset']] }),
              btns(L({ key: 'autoGain', label: 'Auto range' }), L({ key: 'swapXY', label: 'Swap X↔Y' }))))),
        section('Screen',
          row(K({ key: 'rotation', label: 'Rotation', min: -180, max: 180, bipolar: true, step: 1, fmt: (v) => `${Math.round(v)}°`, tip: 'XY and Phase' }),
            K({ key: 'zoom', label: 'Zoom', min: 0.25, max: 4, log: true, fmt: times }),
            h('div', { class: 'fp-cell' }, h('button', { class: 'btn ghost sm', text: 'Center', onclick: onResetView, title: 'Reset position, zoom and rotation' })))),
        tip('On the screen: scroll to zoom, drag to move, Shift-drag to rotate, double-click to reset.'),
      ];
    },

    time: () => [
      section('Horizontal',
        row(K({ key: 'timeDiv', label: 'Time/div', min: 0.05, max: 20, log: true, fmt: timeFmt }),
          K({ key: 'hPos', label: 'Position', min: -1, max: 1, bipolar: true, fmt: (v) => `${Math.round(v * 50)}%`, tip: 'Move the trigger point; right shows what came before it' }),
          stack(btns(L({ key: 'mag10', label: '×10 mag' }), L({ key: 'dual', label: 'Dual trace' }))))),
      section('Trigger',
        row(K({ key: 'trigLevel', label: 'Level', min: -1, max: 1, bipolar: true, fmt: div4 }),
          stack(
            S({ key: 'trigSource', label: 'Source', options: [['mid', 'Mid'], ['l', 'CH1'], ['r', 'CH2']] }),
            S({ key: 'trigSlope', label: 'Slope', options: [['rise', '↗ Rise'], ['fall', '↘ Fall']] }),
            S({ key: 'trigMode', label: 'Mode', options: [['auto', 'Auto', 'Free-runs when nothing triggers'], ['normal', 'Normal', 'Only sweeps on a trigger']] })))),
      section('Polar', S({ key: 'echoMode', label: 'Echo rings', options: [['hits', 'On hits', 'A ring bursts out on each big hit'], ['steady', 'Steady', 'Older waveforms as fixed rings']] }), row(K({ key: 'symmetry', label: 'Symmetry', min: 1, max: 8, step: 1, fmt: (v) => `${Math.round(v)}×` }), K({ key: 'echo', label: 'Echo', min: 0, max: 1, fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off'), tip: 'Rings that burst out on big hits (or steady rings of older waveforms)' }), K({ key: 'hitSense', label: 'Hit sense', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%`, tip: 'How easily a hit fires a ring' }))),
      tip('The timebase drives Sweep; Polar uses the same window and trigger.'),
    ],

    mode: () => {
      const mode = MODES.find((x) => x.id === settings.mode);
      const per = {
        xy: () => [btns(L({ key: 'rotate', label: 'Goniometer (M/S)', tip: 'Mono shows as a vertical line' }))],
        phase: () => [row(K({ key: 'tau', label: 'Delay', min: 1, max: 480, log: true, step: 1, fmt: (v) => `${((v / sampleRate()) * 1000).toFixed(2)} ms` }))],
        sweep: () => [tip('Time/div, trigger and dual trace are on the Timebase tab.')],
        polar: () => [S({ key: 'echoMode', label: 'Echo rings', options: [['hits', 'On hits', 'A ring bursts out on each big hit'], ['steady', 'Steady', 'Older waveforms as fixed rings']] }), row(K({ key: 'symmetry', label: 'Symmetry', min: 1, max: 8, step: 1, fmt: (v) => `${Math.round(v)}×` }), K({ key: 'echo', label: 'Echo', min: 0, max: 1, fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off'), tip: 'Rings that burst out on big hits (or steady rings of older waveforms)' }), K({ key: 'hitSense', label: 'Hit sense', min: 0, max: 1, fmt: (v) => `${Math.round(v * 100)}%`, tip: 'How easily a hit fires a ring' }), K({ key: 'timeDiv', label: 'Window', min: 0.3, max: 20, log: true, fmt: (v) => `${(v * 10).toFixed(v < 1 ? 1 : 0)} ms` }))],
        cover: () => [
          S({ key: 'coverStyle', label: 'Style (C)', options: [['lines', 'Lines'], ['spiral', 'Spiral scan']] }),
          grid(
            K({ key: 'detail', label: 'Detail', min: 0.1, max: 1, fmt: pct }),
            K({ key: 'wobble', label: 'Wobble', min: 0, max: 1, fmt: pct, tip: 'How much the audio shakes the drawing' }),
            K({ key: 'pulse', label: 'Pulse', min: 0, max: 1, fmt: pct, tip: 'Beat pulse' })),
          btns(L({ key: 'titleCards', label: 'Title cards' })),
        ],
      };
      return [
        section(`${mode.label} mode`, tip(mode.hint), ...per[settings.mode]()),
        section('Choosing modes',
          btns(L({ key: 'autoPick', label: 'Auto mode', tip: 'Switch to XY or Phase for each song by its stereo width' })),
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
      return [
        section('Presets', h('div', { class: 'looks' }, ...cards)),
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
            h('button', {
              class: 'btn sm', text: 'Copy link to this look',
              onclick: async () => {
                const url = `${location.origin}/#look=${encodeLook()}`;
                try {
                  await navigator.clipboard.writeText(url);
                  toast('Link copied. Opening it applies this look.', { timeout: 3000 });
                } catch {
                  prompt('Copy this link:', url);
                }
              },
            }),
            h('button', { class: 'btn ghost sm', text: 'Reset everything', onclick: resetSettings }))),
      ];
    },
  };

  const tabs = h('div', { class: 'fp-tabs', role: 'tablist' });
  const page = h('div', { class: 'fp-page' });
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
  }
  root.replaceChildren(tabs, page);
  render();

  let looksTimer = 0;
  onChange((key) => {
    if (key === 'mode') return tab === 'mode' ? render() : undefined;
    for (const c of controls) if (c.key === key) c.sync();
    if (tab === 'looks' && LOOK_KEYS.includes(key)) {
      clearTimeout(looksTimer);
      looksTimer = setTimeout(render, 120);
    }
  });
  return {
    refreshTints: () => controls.filter((c) => c.key === 'tint').forEach((c) => c.sync()),
    show: (id) => {
      tab = id;
      render();
    },
  };
}
