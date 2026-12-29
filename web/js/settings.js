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
  // input
  autoGain: true,
  gain: 1,
  // modes
  rotate: false,
  tau: 22,
  timeDiv: 2,
  dual: false,
  symmetry: 1,
  detail: 0.55,
  wobble: 0.3,
  pulse: 0.6,
  titleCards: true,
  coverStyle: 'lines',
  // behaviour
  autoMode: true,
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

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const out = {};
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof raw[k] === typeof DEFAULTS[k]) out[k] = raw[k];
    }
    if (!MODES.some((m) => m.id === out.mode)) delete out.mode;
    if (out.tint && !TINTS[out.tint]) delete out.tint;
    if (out.coverStyle && !['lines', 'spiral'].includes(out.coverStyle)) delete out.coverStyle;
    if (out.ultraLayout && !['wide', 'three', 'off'].includes(out.ultraLayout)) delete out.ultraLayout;
    if (out.smooth && ![1, 2, 4, 8].includes(out.smooth)) delete out.smooth;
    return out;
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
