// Controls panel, built from a schema so mode-specific knobs swap in and out.

import { settings, set, onChange, DEFAULTS, TINTS, MODES, resetSettings } from './settings.js';
import { h } from './util.js';

const pct = (v) => `${Math.round(v * 100)}%`;

const COMMON = [
  { section: 'Display' },
  { key: 'intensity', label: 'Intensity', min: 0.2, max: 3, log: true, fmt: (v) => v.toFixed(2) },
  { key: 'persistence', label: 'Persistence', min: 0, max: 1, fmt: pct },
  { key: 'beam', label: 'Focus', min: 0.6, max: 4, log: true, fmt: (v) => `${v.toFixed(1)} px` },
  { key: 'bloom', label: 'Glow', min: 0, max: 2.5, fmt: pct },
  { key: 'graticule', label: 'Graticule', min: 0, max: 1, fmt: pct },
  { key: 'smooth', label: 'Beam smoothing', type: 'choice', options: [[1, 'Off'], [2, '2×'], [4, '4×'], [8, '8×']] },
  { key: 'curve', label: 'CRT curvature', type: 'toggle' },
  { key: 'ultraLayout', label: 'Ultrawide (21:9 and wider)', type: 'choice', options: [['wide', 'Wide grid'], ['three', 'Three screens'], ['off', 'Off']] },
  { section: 'Phosphor', type: 'tints' },
  { section: 'Input' },
  { key: 'autoMode', label: 'Auto mode (XY or Phase per song)', type: 'toggle' },
  { key: 'autoGain', label: 'Auto gain', type: 'toggle' },
  { key: 'gain', label: 'Gain', min: 0.25, max: 4, log: true, fmt: (v) => `×${v.toFixed(2)}` },
];

const PER_MODE = {
  xy: [{ key: 'rotate', label: 'Goniometer (mid/side)', type: 'toggle' }],
  phase: [
    {
      key: 'tau',
      label: 'Delay',
      min: 1,
      max: 480,
      log: true,
      step: 1,
      fmt: (v, sr = 48000) => `${Math.round(v)} smp · ${((v / sr) * 1000).toFixed(2)} ms`,
    },
  ],
  sweep: [
    { key: 'timeDiv', label: 'Time / div', min: 0.1, max: 20, log: true, fmt: (v) => (v < 1 ? `${Math.round(v * 1000)} µs` : `${v.toFixed(1)} ms`) },
    { key: 'dual', label: 'Dual trace (L / R)', type: 'toggle' },
  ],
  polar: [
    { key: 'timeDiv', label: 'Window', min: 0.3, max: 20, log: true, fmt: (v) => `${(v * 10).toFixed(v < 1 ? 1 : 0)} ms` },
    { key: 'symmetry', label: 'Symmetry', min: 1, max: 8, step: 1, fmt: (v) => `${Math.round(v)}×` },
  ],
  cover: [
    { key: 'coverStyle', label: 'Style (C)', type: 'choice', options: [['lines', 'Lines'], ['spiral', 'Spiral scan']] },
    { key: 'detail', label: 'Detail', min: 0.1, max: 1, fmt: pct },
    { key: 'wobble', label: 'Audio wobble', min: 0, max: 1, fmt: pct },
    { key: 'pulse', label: 'Beat pulse', min: 0, max: 1, fmt: pct },
    { key: 'titleCards', label: 'Title cards on track change', type: 'toggle' },
  ],
};

function rangeControl(c) {
  const toPos = c.log ? (v) => Math.log(v / c.min) / Math.log(c.max / c.min) : (v) => (v - c.min) / (c.max - c.min);
  const fromPos = c.log ? (p) => c.min * Math.pow(c.max / c.min, p) : (p) => c.min + p * (c.max - c.min);
  const input = h('input', { type: 'range', min: 0, max: 1000, step: 1, 'aria-label': c.label });
  const out = h('output');
  const sync = () => {
    const v = settings[c.key];
    const p = Math.max(0, Math.min(1, toPos(v)));
    input.value = String(Math.round(p * 1000));
    input.style.setProperty('--p', `${p * 100}%`);
    out.textContent = c.fmt(v);
  };
  input.addEventListener('input', () => {
    let v = fromPos(Number(input.value) / 1000);
    if (c.step) v = Math.round(v / c.step) * c.step;
    set(c.key, v);
  });
  input.addEventListener('dblclick', () => set(c.key, DEFAULTS[c.key]));
  sync();
  return { el: h('div', { class: 'knob' }, h('div', { class: 'knob-top' }, h('label', { text: c.label }), out), input), sync };
}

function toggleControl(c) {
  const btn = h('button', { class: 'switch', role: 'switch', 'aria-label': c.label }, h('i'));
  const sync = () => btn.setAttribute('aria-checked', String(!!settings[c.key]));
  btn.addEventListener('click', () => set(c.key, !settings[c.key]));
  sync();
  return { el: h('div', { class: 'knob toggle', onclick: (e) => e.target === e.currentTarget && btn.click() }, h('label', { text: c.label }), btn), sync };
}

function choiceControl(c) {
  const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': c.label });
  for (const [v, text] of c.options)
    seg.append(h('button', { 'data-v': String(v), role: 'radio', text, onclick: () => set(c.key, v) }));
  const sync = () => {
    for (const b of seg.children) b.setAttribute('aria-checked', String(b.dataset.v === String(settings[c.key])));
  };
  sync();
  return { el: h('div', { class: 'knob' }, h('div', { class: 'knob-top' }, h('label', { text: c.label })), seg), sync };
}

function tintControl(getAlbum) {
  const wrap = h('div', { class: 'tints' });
  const sync = () => {
    for (const b of wrap.children) b.setAttribute('aria-pressed', String(b.dataset.tint === settings.tint));
    const a = getAlbum();
    const ab = wrap.querySelector('[data-tint="album"]');
    if (ab) ab.style.setProperty('--sw', a ? tintCss(a) : '#888');
  };
  for (const [id, t] of Object.entries(TINTS)) {
    const b = h('button', { class: 'swatch', 'data-tint': id, title: t.name, 'aria-label': t.name, onclick: () => set('tint', id) });
    if (t.rgb) b.style.setProperty('--sw', tintCss(t.rgb));
    wrap.append(b);
  }
  sync();
  return { el: wrap, sync };
}

/** What a phosphor colour looks like at moderate brightness, as CSS. */
export function tintCss(rgb, e = 1.1) {
  const c = rgb.map((v) => Math.round(255 * Math.pow(1 - Math.exp(-e * v * 1.9), 0.86)));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function buildKnobs(root, { getAlbumTint, sampleRate }) {
  let controls = [];

  const render = () => {
    controls = [];
    const add = (c) => {
      const ctl =
        c.type === 'toggle' ? toggleControl(c) : c.type === 'choice' ? choiceControl(c) : rangeControl({ ...c, fmt: (v) => c.fmt(v, sampleRate()) });
      controls.push({ key: c.key, ...ctl });
      return ctl.el;
    };
    const kids = [];
    for (const c of COMMON) {
      if (c.section) {
        kids.push(h('h3', { class: 'knob-section', text: c.section }));
        if (c.type === 'tints') {
          const t = tintControl(getAlbumTint);
          controls.push({ key: 'tint', ...t });
          kids.push(t.el);
        }
        continue;
      }
      kids.push(add(c));
    }
    const mode = MODES.find((m) => m.id === settings.mode);
    kids.push(h('h3', { class: 'knob-section', text: `${mode.label} mode` }));
    kids.push(h('p', { class: 'knob-hint', text: mode.hint }));
    for (const c of PER_MODE[settings.mode] || []) kids.push(add(c));
    kids.push(
      h(
        'div',
        { class: 'knob-foot' },
        h('button', { class: 'btn ghost sm', text: 'Reset to defaults', onclick: resetSettings }),
        h('span', { class: 'fine', text: 'Double-click a slider to reset it' })
      )
    );
    root.replaceChildren(...kids);
  };

  render();
  onChange((key) => {
    if (key === 'mode') return render();
    for (const c of controls) if (c.key === key) c.sync();
  });
  return { refreshTints: () => controls.filter((c) => c.key === 'tint').forEach((c) => c.sync()) };
}
