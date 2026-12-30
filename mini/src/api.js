// Thin Spotify Web API client. Every failure surfaces as an Error with a
// message fit for the status line.
import { accessToken, AuthError } from './auth.js';
import { block, blockedUntil, forgetPlayer, savePlayer, savedPlayer } from './shared.js';

const BASE = 'https://api.spotify.com/v1';
const MAX_WAIT = 10_000; // a longer wait becomes an error, not a hang

export class ApiError extends Error {
  constructor(message, status = 0, reason = '') {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(method, path) {
  let refreshed = false;
  let limited = false;
  let force = false;
  for (;;) {
    const wait = blockedUntil() - Date.now();
    if (wait > MAX_WAIT) throw new ApiError(`Spotify is limiting requests, ${Math.ceil(wait / 1000)} s to go`, 429);
    if (wait > 0) await sleep(wait);
    const token = await accessToken(force);
    force = false;
    let res, text;
    try {
      res = await fetch(BASE + path, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      text = await res.text();
    } catch {
      throw new ApiError('network error reaching Spotify');
    }
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // some control endpoints answer 200 with a non-JSON body
    }
    if (res.ok) {
      if (method !== 'GET') forgetPlayer();
      return body;
    }

    if (res.status === 401) {
      if (!refreshed) {
        refreshed = force = true;
        continue;
      }
      throw new AuthError('run: phosphor-mini login');
    }
    if (res.status === 429) {
      const secs = Number(res.headers.get('retry-after')) || 1;
      block(Date.now() + Math.max(1, secs) * 1000);
      if (!limited) {
        limited = true;
        continue;
      }
      throw new ApiError('rate limited by Spotify', 429);
    }
    const reason = body?.error?.reason ?? '';
    if (reason === 'PREMIUM_REQUIRED') throw new ApiError('needs Spotify Premium', res.status, reason);
    if (reason === 'NO_ACTIVE_DEVICE') {
      throw new ApiError('no active device: start Spotify somewhere', res.status, reason);
    }
    throw new ApiError(`Spotify: ${body?.error?.message || res.status}`, res.status, reason);
  }
}

/** Player state, or null when there is no active device. */
export async function getPlayer() {
  const raw = await request('GET', '/me/player?additional_types=episode');
  savePlayer(raw);
  return raw;
}

/** The same, for callers that ask often: reuses an answer a few seconds old, or an older one while rate limited. */
export async function getPlayerShared() {
  const saved = savedPlayer(blockedUntil() > Date.now());
  if (saved !== undefined) return saved;
  try {
    return await getPlayer();
  } catch (err) {
    const last = err.status === 429 ? savedPlayer(true) : undefined;
    if (last !== undefined) return last;
    throw err;
  }
}
export const play = () => request('PUT', '/me/player/play');
export const pause = () => request('PUT', '/me/player/pause');
export const next = () => request('POST', '/me/player/next');
export const previous = () => request('POST', '/me/player/previous');
export const seek = (ms) => request('PUT', `/me/player/seek?position_ms=${Math.round(ms)}`);
export const volume = (pct) => request('PUT', `/me/player/volume?volume_percent=${Math.round(pct)}`);
export const shuffle = (on) => request('PUT', `/me/player/shuffle?state=${Boolean(on)}`);
export const repeat = (mode) => request('PUT', `/me/player/repeat?state=${mode}`);

/** Normalise the raw player JSON into what the UI and CLI show. */
export function summarise(raw) {
  if (!raw) return null;
  const item = raw.item;
  const images = item?.album?.images ?? item?.images ?? item?.show?.images ?? [];
  const art = images.find((i) => i.width === 640) ?? images[0];
  return {
    playing: Boolean(raw.is_playing),
    title: item?.name ?? (raw.currently_playing_type === 'ad' ? 'Advertisement' : 'Unknown item'),
    artist: item?.artists?.map((a) => a.name).join(', ') ?? item?.show?.name ?? '',
    album: item?.album?.name ?? '',
    duration: item?.duration_ms ?? 0,
    progress: raw.progress_ms ?? 0,
    artUrl: art?.url ?? null,
    device: raw.device?.name ?? '',
    volume: raw.device?.volume_percent ?? null,
    shuffle: Boolean(raw.shuffle_state),
    repeat: raw.repeat_state ?? 'off',
  };
}
