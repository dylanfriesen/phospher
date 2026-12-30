// What separate runs of phosphor-mini need to tell each other. The herdr strip starts a new process every
// couple of seconds, so without this each one would ask Spotify again, even while Spotify says to wait.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DIR = join(homedir(), '.cache', 'phosphor-mini');
const FRESH_PLAYING = 5000;
const FRESH_IDLE = 8000;
const STALE_LIMIT = 10 * 60_000; // while rate limited, an answer this old is still better than none

function read(name) {
  try {
    return JSON.parse(readFileSync(join(DIR, name), 'utf8'));
  } catch {
    return null; // missing or damaged: carry on without it
  }
}
function write(name, value) {
  try {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const tmp = join(DIR, `${name}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, join(DIR, name));
  } catch {
    // only a cache
  }
}

/** The herdr strip is switched off while ~/.config/phosphor-mini/strip-off exists; delete the file to bring it back. */
export const stripOff = () => existsSync(join(homedir(), '.config', 'phosphor-mini', 'strip-off'));

/** When Spotify accepts requests again (ms since the epoch, 0 = now). */
export const blockedUntil = () => Number(read('limit.json')?.until) || 0;
export function block(until) {
  if (until > blockedUntil()) write('limit.json', { until });
}

export const savePlayer = (raw) => write('player.json', { at: Date.now(), raw: raw ?? null });
/** After a command the saved state is wrong. */
export const forgetPlayer = () => rmSync(join(DIR, 'player.json'), { force: true });

/**
 * The last player state, moved on by the time that has passed, or undefined when it is too old to use.
 * Once the song should have ended it only counts while rate limited.
 */
export function savedPlayer(limited = false) {
  const saved = read('player.json');
  const age = Date.now() - saved?.at;
  if (!saved || !(age >= 0)) return undefined;
  const raw = saved.raw;
  const playing = Boolean(raw?.is_playing);
  if (age > (limited ? STALE_LIMIT : playing ? FRESH_PLAYING : FRESH_IDLE)) return undefined;
  if (!playing) return raw;
  const progress = (raw.progress_ms ?? 0) + age, end = raw.item?.duration_ms ?? Infinity;
  if (progress >= end && !limited) return undefined;
  return { ...raw, progress_ms: Math.min(progress, end) };
}
