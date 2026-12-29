// Persisted user settings with change subscriptions.

const KEY = 'phosphor.settings.v1';

export const DEFAULTS = Object.freeze({
  mode: 'xy',
  // display
  intensity: 1,
  persistence: 0.62,
  beam: 1.1,
  bloom: 0.7,
  graticule: 0.7,
  curve: true,
  smooth: 4,
  ultraLayout: 'wide', // on a 21:9+ window: 'wide' grid, 'three' screens, or 'off'
  tint: 'p31',
  velocity: 1, // 1 = a real beam (fast moves dim), 0 = even brightness everywhere
  afterglow: 0, // P7-style: a short blue-white flash at the beam head over the long trail
  gratStyle: 'full', // full | cross | frame | off
  readout: true,
  // input
  autoGain: true,
  gain: 1,
  // channels (CH1 = left = X, CH2 = right = Y)
  ch1Gain: 1,
  ch2Gain: 1,
  ch1Pos: 0,
  ch2Pos: 0,
  ch1Inv: false,
  ch2Inv: false,
  swapXY: false,
  coupling: 'dc', // ac removes any DC offset
  lowpass: 0, // Hz, 0 = off
  rotation: 0, // degrees, XY and Phase
  zoom: 1,
  // timebase and trigger (Sweep and Polar)
  trigSource: 'mid', // mid | l | r
  trigSlope: 'rise', // rise | fall
  trigLevel: 0, // screen units, -1..1
  trigMode: 'auto', // auto | normal
  hPos: 0, // -1..1 of the window: negative shows what came before the trigger
  mag10: false,
  // modes
  rotate: false,
  tau: 22,
  timeDiv: 2,
  dual: false,
  symmetry: 1,
  echo: 0, // Polar echo amount, 0..1 (0 = off)
  echoMode: 'hits', // hits: rings burst out on each big hit; steady: older waveforms as fixed rings
  hitSense: 0.5, // how easily a hit fires, 0..1
  detail: 0.55,
  wobble: 0.3,
  pulse: 0.6,
  titleCards: true,
  coverStyle: 'lines',
  // behaviour
  autoPick: false, // auto mode: XY or Phase per song. Off: the mode you pick stays put
});

export const MODES = [
  { id: 'xy', label: 'XY', hint: 'Left channel → X, right channel → Y' },
  { id: 'phase', label: 'Phase', hint: 'The signal against itself, a moment later' },
  { id: 'sweep', label: 'Sweep', hint: 'Classic triggered waveform' },
  { id: 'polar', label: 'Polar', hint: 'Waveform wrapped around a circle' },
  { id: 'cover', label: 'Cover', hint: 'Album art traced by the beam' },
];

// Phosphor colours. rgb is the per-channel absorption used by the tonemapper:
// the strongest channel saturates first, so bright cores burn towards white.
export const TINTS = {
  p31: { name: 'P31 green', rgb: [0.3, 1.0, 0.45] },
  p7: { name: 'P7 blue', rgb: [0.4, 0.72, 1.0] },
  p3: { name: 'P3 amber', rgb: [1.0, 0.56, 0.14] },
  rose: { name: 'Rose', rgb: [1.0, 0.3, 0.66] },
  p4: { name: 'P4 white', rgb: [0.85, 0.92, 1.0] },
  album: { name: 'From the album art', rgb: null },
};

/** Keep only known keys of the right type with valid choices: stored settings, templates and links. */
export function sanitize(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of Object.keys(DEFAULTS)) {
    const v = raw[k];
    if (typeof v === typeof DEFAULTS[k] && (typeof v !== 'number' || Number.isFinite(v))) out[k] = v;
  }
  if (out.mode && !MODES.some((m) => m.id === out.mode)) delete out.mode;
  if (out.tint && !TINTS[out.tint]) delete out.tint;
  const choices = {
    coverStyle: ['lines', 'spiral'],
    ultraLayout: ['wide', 'three', 'off'],
    gratStyle: ['full', 'cross', 'frame', 'off'],
    coupling: ['ac', 'dc'],
    trigSource: ['mid', 'l', 'r'],
    trigSlope: ['rise', 'fall'],
    trigMode: ['auto', 'normal'],
    echoMode: ['hits', 'steady'],
  };
  for (const [k, ok] of Object.entries(choices)) if (k in out && !ok.includes(out[k])) delete out[k];
  if ('smooth' in out && ![1, 2, 4, 8].includes(out.smooth)) delete out.smooth;
  return out;
}

function load() {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) || '{}'));
  } catch {
    return {};
  }
}

export const settings = { ...DEFAULTS, ...load() };
const subs = new Set();
let saveTimer = 0;

export function set(key, value) {
  if (settings[key] === value) return;
  settings[key] = value;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(settings)), 250);
  for (const fn of subs) fn(key, value);
}

export function onChange(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function resetSettings() {
  const mode = settings.mode;
  for (const k of Object.keys(DEFAULTS)) if (k !== 'mode') set(k, DEFAULTS[k]);
  set('mode', mode);
}

// ---- looks: built-in presets, your own, and share links ---------------------

/** The settings a "look" carries: how it draws, not how the signal is wired. */
export const LOOK_KEYS = [
  'intensity', 'persistence', 'beam', 'bloom', 'graticule', 'gratStyle', 'curve', 'tint',
  'smooth', 'velocity', 'afterglow', 'readout', 'pulse', 'wobble',
];

export const PRESETS = [
  { id: 'classic', name: 'Classic', desc: 'Green P31 tube, the defaults', values: {} },
  { id: 'crisp', name: 'Crisp', desc: 'Sharp beam, short trails. Best for oscilloscope music', values: { persistence: 0.28, bloom: 0.35, beam: 0.85, smooth: 8, intensity: 1.15, curve: false } },
  { id: 'dreamy', name: 'Dreamy', desc: 'Long trails that glow and drift', values: { persistence: 0.9, bloom: 1.9, beam: 1.6, intensity: 0.9, afterglow: 0.3 } },
  { id: 'club', name: 'Club', desc: 'Bright and punchy, pulses with the beat', values: { intensity: 1.7, bloom: 2.1, persistence: 0.7, pulse: 1, wobble: 0.6, tint: 'rose', velocity: 0.55 } },
  { id: 'lab', name: 'Lab', desc: 'Clean instrument look with every readout', values: { tint: 'p7', bloom: 0.25, graticule: 1, curve: false, readout: true, persistence: 0.5 } },
  { id: 'vintage', name: 'Vintage', desc: 'Amber tube with a warm afterglow', values: { tint: 'p3', curve: true, afterglow: 0.55, persistence: 0.75, bloom: 1.1, beam: 1.4 } },
  { id: 'p7', name: 'Radar', desc: 'P7 phosphor: a blue-white flash, a long yellow-green tail', values: { tint: 'p31', afterglow: 0.85, persistence: 0.93, bloom: 0.9, velocity: 0.8 } },
];

export function applyLook(values) {
  for (const k of LOOK_KEYS) set(k, k in values ? values[k] : DEFAULTS[k]);
}

export function currentLook() {
  const out = {};
  for (const k of LOOK_KEYS) if (settings[k] !== DEFAULTS[k]) out[k] = settings[k];
  return out;
}

/** The look in a URL-safe string, for share links (#look=...). Only known keys of the right type survive decoding. */
export function encodeLook(look = currentLook()) {
  return btoa(JSON.stringify(look)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeLook(str) {
  try {
    const raw = JSON.parse(atob(str.replace(/-/g, '+').replace(/_/g, '/')));
    const out = {};
    for (const k of LOOK_KEYS) if (k in raw && typeof raw[k] === typeof DEFAULTS[k]) out[k] = raw[k];
    if (out.tint && !TINTS[out.tint]) delete out.tint;
    return out;
  } catch {
    return null;
  }
}

// ---- templates: a whole scope setup (mode and every control) ----------------------------

/** Settings that describe this screen or how you like to work, not a scope setup: never in a template. */
const NOT_IN_TEMPLATE = ['autoPick', 'ultraLayout'];
export const TEMPLATE_KEYS = Object.keys(DEFAULTS).filter((k) => !NOT_IN_TEMPLATE.includes(k));

export function snapshot() {
  const out = {};
  for (const k of TEMPLATE_KEYS) out[k] = settings[k];
  return out;
}

/** Apply a template; anything it doesn't mention goes back to its default. The mode is set last. */
export function applyTemplate(values) {
  const v = sanitize(values);
  for (const k of TEMPLATE_KEYS) if (k !== 'mode') set(k, k in v ? v[k] : DEFAULTS[k]);
  set('mode', v.mode || DEFAULTS.mode);
}

export const sameSetup = (a, b) => TEMPLATE_KEYS.every((k) => (k in a ? a[k] : DEFAULTS[k]) === (k in b ? b[k] : DEFAULTS[k]));

/**
 * Starter templates: whole setups tuned for a kind of music. Applying one is like applying your own;
 * save it under Templates to keep a copy you can change.
 */
export const STARTERS = [
  {
    id: 'shockwave', name: 'Shockwave', tag: 'Polar · hits', desc: 'Every kick fires a ring that bursts out and fades. Built for drops.',
    values: { mode: 'polar', symmetry: 3, timeDiv: 1.6, echo: 0.85, echoMode: 'hits', hitSense: 0.6, tint: 'rose', persistence: 0.55, bloom: 1.5, intensity: 1.25, afterglow: 0.35, beam: 1.2, gratStyle: 'cross', graticule: 0.5 },
  },
  {
    id: 'kaleido', name: 'Kaleidoscope', tag: 'Polar · ×6', desc: 'A six-fold mandala that blooms on the beat, in P7 blue.',
    values: { mode: 'polar', symmetry: 6, timeDiv: 1.2, echo: 0.4, echoMode: 'hits', hitSense: 0.45, tint: 'p7', persistence: 0.72, bloom: 1.2, intensity: 1.1, afterglow: 0.2, gratStyle: 'off' },
  },
  {
    id: 'oscmusic', name: 'Oscilloscope Music', tag: 'XY · crisp', desc: 'A sharp beam and fast phosphor for music that draws pictures.',
    values: { mode: 'xy', tint: 'p31', persistence: 0.28, bloom: 0.35, beam: 0.85, smooth: 8, intensity: 1.15, velocity: 1, curve: false, gratStyle: 'frame', graticule: 0.55 },
  },
  {
    id: 'bassknots', name: 'Bass Knots', tag: 'Phase · low-pass', desc: 'Filters everything but the bass, so wobbles draw clean knots.',
    values: { mode: 'phase', tau: 180, lowpass: 900, coupling: 'ac', zoom: 0.85, tint: 'p3', persistence: 0.68, bloom: 1.25, afterglow: 0.4, intensity: 1.2, beam: 1.3, gratStyle: 'cross', graticule: 0.45 },
  },
  {
    id: 'radar', name: 'Radar', tag: 'Sweep · dual', desc: 'Both channels sweep with a long P7 afterglow behind the beam.',
    values: { mode: 'sweep', dual: true, timeDiv: 5, tint: 'p31', persistence: 0.93, afterglow: 0.85, bloom: 0.9, velocity: 0.8, graticule: 0.9, trigSource: 'mid' },
  },
  {
    id: 'labbench', name: 'Lab Bench', tag: 'Sweep · triggered', desc: 'A steady triggered waveform with every readout, like the real thing.',
    values: { mode: 'sweep', timeDiv: 1, trigSource: 'l', trigSlope: 'rise', trigMode: 'auto', tint: 'p7', intensity: 1.6, beam: 1.05, bloom: 0.4, persistence: 0.4, graticule: 1, gratStyle: 'full', curve: false, readout: true, smooth: 8 },
  },
  {
    id: 'neonstereo', name: 'Neon Stereo', tag: 'XY · goniometer', desc: 'The stereo field stood upright and glowing: mono is a line, width blooms out.',
    values: { mode: 'xy', rotate: true, tint: 'rose', persistence: 0.75, bloom: 2, intensity: 1.3, zoom: 1.15, afterglow: 0.2, velocity: 0.6, gratStyle: 'cross', graticule: 0.4 },
  },
  {
    id: 'coverglow', name: 'Cover Glow', tag: 'Cover · album colour', desc: 'The album art in its own colour, shaking and pulsing with the beat.',
    values: { mode: 'cover', coverStyle: 'lines', wobble: 0.55, pulse: 0.9, titleCards: true, tint: 'album', bloom: 1.3, persistence: 0.6, afterglow: 0.3, detail: 0.6, gratStyle: 'off' },
  },
  {
    id: 'spiral', name: 'Spiral Portrait', tag: 'Cover · spiral scan', desc: 'The cover scanned as one glowing spiral on a curved amber tube.',
    values: { mode: 'cover', coverStyle: 'spiral', detail: 0.7, wobble: 0.15, pulse: 0.5, tint: 'p3', curve: true, bloom: 0.9, persistence: 0.5, gratStyle: 'off' },
  },
  {
    id: 'vintage', name: 'Vintage Tube', tag: 'XY · amber', desc: 'A warm amber tube with a long afterglow and a centre cross.',
    values: { mode: 'xy', tint: 'p3', curve: true, afterglow: 0.55, persistence: 0.75, bloom: 1.1, beam: 1.4, gratStyle: 'cross', graticule: 0.6, smooth: 4 },
  },
];

const TPL_KEY = 'phosphor.templates.v1';
export function templates() {
  try {
    const l = JSON.parse(localStorage.getItem(TPL_KEY) || '[]');
    return Array.isArray(l) ? l.filter((t) => t && typeof t.name === 'string' && t.values && typeof t.values === 'object').map((t) => ({ ...t, values: sanitize(t.values) })) : [];
  } catch {
    return [];
  }
}
export function saveTemplates(list) {
  localStorage.setItem(TPL_KEY, JSON.stringify(list.slice(0, 60)));
}

/** A template as a URL-safe string, for share links (#t=...): only the values that differ from the defaults. */
export function encodeSetup(values) {
  const diff = {};
  for (const k of TEMPLATE_KEYS) if (values[k] !== undefined && values[k] !== DEFAULTS[k]) diff[k] = values[k];
  const bytes = new TextEncoder().encode(JSON.stringify(diff));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeSetup(str) {
  try {
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    return sanitize(JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))));
  } catch {
    return null;
  }
}

const USER_KEY = 'phosphor.looks.v1';
export function userLooks() {
  try {
    const l = JSON.parse(localStorage.getItem(USER_KEY) || '[]');
    return Array.isArray(l) ? l.filter((x) => x && typeof x.name === 'string' && x.values) : [];
  } catch {
    return [];
  }
}
export function saveUserLooks(list) {
  localStorage.setItem(USER_KEY, JSON.stringify(list.slice(0, 40)));
}
