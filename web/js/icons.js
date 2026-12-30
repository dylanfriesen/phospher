// Inline SVG icons (24px grid). Filled icons set fill; the rest are 1.8px strokes.

const NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  play: { fill: true, d: 'M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z' },
  pause: { fill: true, d: 'M6.5 5h3.6v14H6.5zM13.9 5h3.6v14h-3.6z' },
  next: { fill: true, d: 'M5.5 6.2v11.6a.7.7 0 0 0 1.1.6l8.6-5.8a.7.7 0 0 0 0-1.2L6.6 5.6a.7.7 0 0 0-1.1.6zM16.5 5.5h2.2v13h-2.2z' },
  prev: { fill: true, d: 'M18.5 6.2v11.6a.7.7 0 0 1-1.1.6l-8.6-5.8a.7.7 0 0 1 0-1.2l8.6-5.8a.7.7 0 0 1 1.1.6zM5.3 5.5h2.2v13H5.3z' },
  shuffle: { d: 'M3 7h3.2c3.6 0 4.8 10 8.6 10H20M17 14l3 3-3 3M3 17h3.2c1.5 0 2.5-1.6 3.3-3.6M13 9.8C13.8 8.2 14.8 7 16.4 7H20M17 4l3 3-3 3' },
  repeat: { d: 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M17 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4M7 21l-3-3 3-3' },
  repeat1: { d: 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M17 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4M7 21l-3-3 3-3M11.5 10.5l1.2-.8v4.6' },
  volume: { d: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11' },
  mute: { d: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9.5l5 5M21 9.5l-5 5' },
  lyrics: { d: 'M4 6h16M4 10.5h10M4 15h13M4 19.5h7' },
  library: { d: 'M5 4.5v15M9.5 4.5v15M14 5l5.5 14' },
  sliders: { d: 'M4 7h9M17 7h3M15 4.8v4.4M4 17h3M11 17h9M9 14.8v4.4' },
  user: { d: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c.8-3.6 3.7-5.5 7.5-5.5s6.700 1.900 7.500 5.500' },
  phone: { d: 'M8 3h8a1.500 1.500 0 0 1 1.500 1.500v15A1.500 1.500 0 0 1 16 21H8a1.500 1.500 0 0 1-1.500-1.500v-15A1.500 1.500 0 0 1 8 3zM11 18h2' },
  clip: { d: 'M4 7h11v10H4zM15 11l5-3v8l-5-3' },
  camera: { d: 'M4 8.5h3.2l1.6-2.5h6.4l1.6 2.5H20V19H4zM12 16.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z' },
  expand: { d: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5' },
  device: { d: 'M4 6h16v10H4zM2.5 19h19M9 16v3M15 16v3' },
  search: { d: 'M10.5 17.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM15.6 15.6L20.5 20.5' },
  close: { d: 'M6 6l12 12M18 6L6 18' },
  back: { d: 'M15 5l-7 7 7 7' },
  wave: { d: 'M2 12h2.5l2-6.5 3.2 13 3.3-10 2.2 6 1.8-2.5H22' },
  logout: { d: 'M14 4.5h4.5v15H14M10 8l-4 4 4 4M6 12h10' },
  heart: { fill: true, d: 'M12 20.3S3.8 15.4 3.8 9.6A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 8.2 2.3c0 5.8-8.2 10.7-8.2 10.7z' },
  clock: { d: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2' },
  playlist: { d: 'M4 6.5h11M4 11h11M4 15.5h6M17 17.8V10l3-1M17 17.8a2 2 0 1 1-2-2 2 2 0 0 1 2 2z' },
  queue: { d: 'M4 6.5h16M4 11.5h9M4 16.5h6M17 12.5v7M13.5 16h7' },
  check: { d: 'M5 12.5l4.5 4.5L19 7.5' },
  disc: { d: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 14.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z' },
  hide: { d: 'M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12zM12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM4 20L20 4' },
};

export function icon(name, cls = '') {
  const def = ICONS[name] || ICONS.wave;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `ic ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', def.d);
  if (def.fill) {
    path.setAttribute('fill', 'currentColor');
  } else {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.append(path);
  return svg;
}

export function setIcon(el, name) {
  if (el.dataset.icon === name && el.querySelector(':scope > svg.ic')) return;
  el.dataset.icon = name;
  el.querySelector(':scope > svg.ic')?.remove();
  el.prepend(icon(name));
}

export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (!el.querySelector(':scope > svg.ic')) el.prepend(icon(el.dataset.icon));
  }
}
