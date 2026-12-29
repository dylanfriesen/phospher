// Builds one full frame: scope on the left, track panel on the right.
import { clean, clock, truncate, width } from './text.js';

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[38;2;80;230;130m';
const HINTS = 'space play/pause · n/p skip · ←/→ seek · +/- vol · s shuffle · r repeat · q quit';

export function scopeSize(cols, rows) {
  return { cols: Math.max(0, Math.floor(Math.min(cols * 0.4, rows * 2.2))), rows };
}

const styled = (text, style, max) => `${style}${truncate(clean(text), max)}${RESET}`;

/** Join [text, style] parts, cutting at `max` cells. */
function parts(list, max) {
  let out = '';
  let used = 0;
  for (const [text, style] of list) {
    const gap = used ? 2 : 0;
    const room = max - used - gap;
    if (room <= 1) break;
    const t = truncate(clean(text), room);
    out += `${' '.repeat(gap)}${style}${t}${RESET}`;
    used += gap + width(t);
  }
  return out;
}

function progressLine(track, max) {
  const left = clock(track.progress);
  const right = clock(track.duration);
  const bar = max - left.length - right.length - 2;
  if (bar < 3) return styled(`${left}/${right}`, GREEN, max);
  const frac = track.duration ? Math.min(1, Math.max(0, track.progress / track.duration)) : 0;
  const at = Math.round(frac * (bar - 1));
  return `${GREEN}${left} ${'━'.repeat(at)}●${DIM}${'─'.repeat(bar - 1 - at)}${RESET}${GREEN} ${right}${RESET}`;
}

function controlLine(track, status, max) {
  const flag = (on) => (on ? GREEN + BOLD : DIM);
  const list = [[track.playing ? '▶' : '⏸', GREEN]];
  // A status message outranks the device details when space is short.
  if (status) list.push([status, '\x1b[33m']);
  if (track.device) list.push([truncate(clean(track.device), 24), '']);
  if (track.volume != null) list.push([`vol ${track.volume}%`, '']);
  list.push(['⤮', flag(track.shuffle)]);
  list.push([track.repeat === 'track' ? '↻1' : '↻', flag(track.repeat !== 'off')]);
  return parts(list, max);
}

function wrap(text, max) {
  const lines = [''];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (!last) lines[lines.length - 1] = word;
    else if (width(`${last} ${word}`) <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.map((l) => truncate(l, max));
}

/** Right-hand panel as `rows` ANSI strings, each at most `max` cells. */
function panel({ track, status, notice }, rows, max) {
  const out = Array(rows).fill('');
  if (max <= 0) return out;
  if (notice) {
    const lines = wrap(notice, max).slice(0, rows);
    const top = Math.floor((rows - lines.length) / 2);
    lines.forEach((line, i) => {
      out[top + i] = `${' '.repeat(Math.floor((max - width(line)) / 2))}${line}`;
    });
    return out;
  }

  let body;
  if (!track) {
    body = [styled('nothing playing', BOLD, max), styled(status || '', DIM, max)];
  } else {
    const byline = [track.artist, track.album].filter(Boolean).join(' · ');
    const showControls = rows >= 4;
    body = [
      styled(track.title, BOLD, max),
      // with no room for the control line, errors borrow the byline
      !showControls && status ? styled(status, '\x1b[33m', max) : styled(byline, DIM, max),
      progressLine(track, max),
    ];
    if (showControls) body.push(controlLine(track, status, max));
    if (rows === 2) body = [body[0], body[2]];
  }
  const hints = rows >= 6;
  const space = hints ? rows - 1 : rows;
  const top = Math.max(0, Math.floor((space - body.length) / 2));
  body.slice(0, rows).forEach((line, i) => {
    out[top + i] = line;
  });
  if (hints) out[rows - 1] = styled(HINTS, DIM, max);
  return out;
}

export function frame(scope, view, cols, rows) {
  const left = scope.render();
  const max = cols - scope.cols - 2;
  const right = panel(view, rows, max);
  let out = '\x1b[?2026h\x1b[H';
  for (let y = 0; y < rows; y++) {
    out += `${left[y] ?? ''}  ${right[y]}\x1b[K${y < rows - 1 ? '\r\n' : ''}`;
  }
  return `${out}\x1b[?2026l`;
}
