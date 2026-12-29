// Terminal lifecycle, input and the render loop.
import { writeSync } from 'node:fs';
import { frame, scopeSize } from './layout.js';
import { DemoPlayer, SpotifyPlayer } from './player.js';
import { Scope } from './scope.js';

const FPS = 24;
// alternate screen, hide cursor, no autowrap, clear
const ENTER = '\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[2J';
const LEAVE = '\x1b[?2026l\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l';

const KEYS = {
  ' ': 'toggle',
  n: 'next',
  p: 'prev',
  '\x1b[D': 'back',
  '\x1bOD': 'back',
  '\x1b[C': 'forward',
  '\x1bOC': 'forward',
  '+': 'louder',
  '=': 'louder',
  '-': 'quieter',
  _: 'quieter',
  s: 'shuffle',
  r: 'repeat',
};

export async function runTui({ demo, frames, size }) {
  const out = process.stdout;
  const input = process.stdin;
  if (!out.isTTY && frames == null) {
    throw new Error('stdout is not a terminal (use --frames N, or `phosphor-mini now`)');
  }

  const player = demo ? new DemoPlayer(demo) : new SpotifyPlayer();
  // load before touching the terminal so a bad --demo path reports cleanly
  if (demo) await player.start();

  const scope = new Scope();
  let cols, rows, last;
  let entered = false;
  let done = false;
  let interval = null;
  let finish;
  const finished = new Promise((resolve) => (finish = resolve));

  const layout = () => {
    cols = size?.cols ?? out.columns ?? 80;
    rows = size?.rows ?? out.rows ?? 7;
    const s = scopeSize(cols, rows);
    scope.resize(s.cols, s.rows);
    last = null;
    if (entered) out.write('\x1b[2J');
  };

  const restore = () => {
    if (!entered) return;
    entered = false;
    try {
      if (input.isTTY) input.setRawMode(false);
    } catch {
      // the terminal may already be gone
    }
    try {
      writeSync(out.fd ?? 1, LEAVE);
    } catch {
      // ditto
    }
  };

  const quit = (code = 0) => {
    if (done) return;
    done = true;
    clearInterval(interval);
    player.stop();
    restore();
    input.pause();
    finish(code);
  };

  const crash = (err) => {
    restore();
    process.stderr.write(`phosphor-mini: ${err?.stack ?? err}\n`);
    process.exit(1);
  };

  const draw = (dt) => {
    player.advance(dt * 1000);
    scope.setPath(player.path);
    const playing = player.track ? player.track.playing : true; // idle figure keeps sweeping
    scope.step(dt, playing);
    const next = frame(scope, player, cols, rows);
    if (next === last) return true;
    last = next;
    return out.write(next);
  };

  const onKeys = (data) => {
    for (const key of data.match(/\x1b(?:\[|O)[0-9;]*[A-Za-z~]|[\s\S]/g) ?? []) {
      if (key === 'q' || key === '\x03') return quit();
      if (KEYS[key]) player.key(KEYS[key]);
    }
  };

  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const onSignal = () => quit();
  for (const s of signals) process.on(s, onSignal);
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  process.on('exit', restore);
  out.on('error', () => quit(1));
  out.on('resize', layout); // Node raises this on SIGWINCH

  layout();
  entered = true;
  out.write(ENTER);
  if (input.isTTY) {
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.on('data', onKeys);
    input.on('end', () => quit());
  }

  if (frames != null) {
    if (!demo) await player.start();
    for (let i = 0; i < frames && !done; i++) {
      if (!draw(1 / FPS)) await new Promise((r) => out.once('drain', r));
      await new Promise((r) => setImmediate(r)); // let keys and signals in
    }
    if (!done) {
      // queue the restore behind the frames so a pipe keeps them in order
      entered = false;
      if (input.isTTY) input.setRawMode(false);
      out.write(LEAVE);
      quit();
    }
  } else if (!done) {
    if (!demo) player.start();
    let then = performance.now();
    let blocked = false;
    interval = setInterval(() => {
      if (blocked) return; // slow terminal: drop frames rather than queue them
      const now = performance.now();
      const dt = Math.min(0.25, (now - then) / 1000);
      then = now;
      if (!draw(dt)) {
        blocked = true;
        out.once('drain', () => (blocked = false));
      }
    }, 1000 / FPS);
  }

  const code = await finished;
  for (const s of signals) process.off(s, onSignal);
  return code;
}
