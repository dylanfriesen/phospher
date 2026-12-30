import * as api from './api.js';
import { hasToken, login, NOT_LOGGED_IN } from './auth.js';
import { clean, clock } from './text.js';
import { runTui } from './tui.js';
import { traceUrl } from './art.js';
import { stripOff } from './shared.js';

/** Beam path -> SVG: strokes only (the jumps between them are left out), a soft wide glow under a bright core. */
function coverSvg(p) {
  const d = [];
  for (let i = 0; i < p.length; i += 2) {
    const x = p[i].toFixed(3), y = (-p[i + 1]).toFixed(3);
    const jump = i === 0 || Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]) > 0.25;
    d.push(`${jump ? 'M' : 'L'}${x} ${y}`);
  }
  const path = d.join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1.25 -1.25 2.5 2.5" width="256" height="256">` +
    `<path d="${path}" fill="none" stroke="#2fa866" stroke-opacity="0.35" stroke-width="0.07" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${path}" fill="none" stroke="#9dffc6" stroke-width="0.022" stroke-linecap="round" stroke-linejoin="round"/>` +
    `</svg>\n`;
}

const HELP = `phosphor-mini: terminal miniplayer for Spotify

usage:
  phosphor-mini                 run the miniplayer
  phosphor-mini login           log in to Spotify (PKCE)
  phosphor-mini now             one line about the current track
  phosphor-mini json            raw /me/player JSON ({} when idle)
  phosphor-mini play | pause | toggle | next | prev
  phosphor-mini vol <0-100>     set the volume
  phosphor-mini --help

miniplayer options:
  --demo <image.jpg>   offline demo using this image as the album art
  --frames <n>         render n frames as fast as possible, then exit
  --size <COLSxROWS>   force the size (for output that is not a terminal)

keys:
  space play/pause   n next   p previous   left/right seek 10 s
  + = volume up      - _ volume down       s shuffle   r repeat   q quit`;

class UsageError extends Error {}

function parseTuiArgs(args) {
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (!['--demo', '--frames', '--size'].includes(flag)) throw new UsageError(`unknown argument: ${flag}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--demo') opts.demo = value;
    if (flag === '--frames') {
      if (!/^\d+$/.test(value)) throw new UsageError('--frames needs a whole number');
      opts.frames = Number(value);
    }
    if (flag === '--size') {
      const m = value.match(/^([1-9]\d{0,3})x([1-9]\d{0,3})$/);
      if (!m) throw new UsageError('--size looks like 80x7');
      opts.size = { cols: Number(m[1]), rows: Number(m[2]) };
    }
  }
  return opts;
}

/** play/pause answer 403 when already in that state; that is not a failure. */
async function setPlaying(on) {
  try {
    await (on ? api.play() : api.pause());
  } catch (err) {
    if (err.status !== 403 || err.reason === 'PREMIUM_REQUIRED') throw err;
    if (api.summarise(await api.getPlayer())?.playing !== on) throw err;
  }
  console.log(on ? 'playing' : 'paused');
}

const COMMANDS = {
  async now() {
    const t = api.summarise(await api.getPlayer());
    if (!t) return console.log('nothing playing');
    const who = t.artist ? ` — ${clean(t.artist)}` : '';
    const where = t.device ? `  (${clean(t.device)})` : '';
    console.log(`${t.playing ? '▶' : '⏸'} ${clean(t.title)}${who}  ${clock(t.progress)}/${clock(t.duration)}${where}`);
  },
  async json() {
    if (stripOff()) return console.log('{}'); // no request at all
    console.log(JSON.stringify((await api.getPlayerShared()) ?? {}));
  },
  play: () => setPlaying(true),
  pause: () => setPlaying(false),
  async toggle() {
    const t = api.summarise(await api.getPlayer());
    if (!t) throw new Error('no active device: start Spotify somewhere');
    await setPlaying(!t.playing);
  },
  async next() {
    await api.next();
    console.log('skipped to next');
  },
  async prev() {
    await api.previous();
    console.log('back to previous');
  },
  async vol(value) {
    await api.volume(value);
    console.log(`volume ${value}%`);
  },
};

export async function main(args) {
  const [command, ...rest] = args;
  try {
    if (args.includes('--help') || args.includes('-h') || command === 'help') {
      console.log(HELP);
      return 0;
    }
    if (command === undefined || command.startsWith('--')) return await runTui(parseTuiArgs(args));
    if (command === 'svg') {
      // The traced cover as an SVG, for the herdr-app widget: `phosphor-mini svg <art url>`.
      if (rest.length !== 1 || !/^https:\/\//.test(rest[0])) throw new UsageError('usage: phosphor-mini svg <https art url>');
      const path = await traceUrl(rest[0]);
      if (!path) throw new Error('that image has no traceable edges');
      process.stdout.write(coverSvg(path));
      return 0;
    }
    if (command !== 'login' && !Object.hasOwn(COMMANDS, command)) {
      throw new UsageError(`unknown command: ${command}`);
    }
    let value;
    if (command === 'vol') {
      value = Number(rest[0]);
      if (rest.length !== 1 || !/^\d{1,3}$/.test(rest[0]) || value > 100) {
        throw new UsageError('usage: phosphor-mini vol <0-100>');
      }
    } else if (rest.length) {
      throw new UsageError(`${command} takes no arguments`);
    }
    if (command === 'login') await login();
    else if (!hasToken()) throw new Error(NOT_LOGGED_IN);
    else await COMMANDS[command](value);
    return 0;
  } catch (err) {
    process.stderr.write(`phosphor-mini: ${err.message}\n`);
    if (err instanceof UsageError) process.stderr.write('try: phosphor-mini --help\n');
    return err instanceof UsageError ? 2 : 1;
  }
}
