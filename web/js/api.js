// Thin Spotify Web API client: auth header, one retry on 401/429, typed errors.

import { clientId, getToken, refresh } from './auth.js';
import { sleep } from './util.js';

const BASE = 'https://api.spotify.com/v1';

export class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
    this.reason = body?.error?.reason || '';
  }
}

// Spotify's Retry-After applies to the whole app, so every request waits it out, not just the one that hit it.
// It is kept in the browser, so a reload or a second tab doesn't start asking again.
const LIMIT_KEY = 'phosphor.limit.v1';
let limit = { until: 0, strikes: 0 };
function loadLimit() {
  try {
    const l = JSON.parse(localStorage.getItem(LIMIT_KEY) || 'null');
    if (l && l.app === clientId() && Number.isFinite(l.until)) limit = { until: l.until, strikes: Number(l.strikes) || 1 };
  } catch {}
}
function saveLimit() {
  try {
    if (limit.strikes) localStorage.setItem(LIMIT_KEY, JSON.stringify({ ...limit, app: clientId() }));
    else localStorage.removeItem(LIMIT_KEY);
  } catch {}
}
loadLimit();
globalThis.addEventListener?.('storage', (e) => e.key === LIMIT_KEY && (e.newValue ? loadLimit() : (limit = { until: 0, strikes: 0 })));

function limited(retryAfter) {
  // Browsers usually can't read Retry-After from Spotify. Then wait longer each time: 5 s, 15 s, 45 s ... 15 minutes.
  const secs = Number(retryAfter) || Math.min(900, 5 * 3 ** limit.strikes);
  limit = { until: Math.max(limit.until, Date.now() + secs * 1000), strikes: limit.strikes + 1 };
  saveLimit();
}
const MAX_WAIT = 10_000; // longer than this and the caller gets an error instead of a hang
/** Milliseconds until Spotify accepts requests again (0 = now). */
export const rateLimitedFor = () => Math.max(0, limit.until - Date.now());

async function waitTurn() {
  const ms = rateLimitedFor();
  if (ms > MAX_WAIT) throw new ApiError(429, `rate limited for ${Math.ceil(ms / 1000)} s`);
  if (ms) await sleep(ms);
}

export async function api(path, { method = 'GET', body, query, retry401 = true, retry429 = true } = {}) {
  const url = new URL(path.startsWith('http') ? path : BASE + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));

  await waitTurn();
  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });

  if (res.status === 401 && retry401) {
    await refresh();
    return api(path, { method, body, query, retry401: false, retry429 });
  }
  if (res.status === 429) limited(res.headers.get('Retry-After'));
  else if (limit.strikes && res.ok) {
    limit = { until: 0, strikes: 0 };
    saveLimit();
  }
  if (res.status === 429 && retry429 && rateLimitedFor() <= MAX_WAIT) {
    return api(path, { method, body, query, retry401, retry429: false });
  }
  if (res.status === 204 || res.status === 202) return null;

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = data?.error?.message || data?.error_description || res.statusText || `HTTP ${res.status}`;
    throw new ApiError(res.status, msg, data);
  }
  return data;
}

/** Turn an API failure into something a person can act on. */
export function explain(err) {
  if (!(err instanceof ApiError)) return err?.message || String(err);
  if (err.status === 429) {
    const s = Math.max(1, Math.ceil(rateLimitedFor() / 1000));
    if (s < 90) return `Spotify is limiting requests. Try again in ${s} s.`;
    const at = new Date(Date.now() + s * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `Spotify is limiting requests. Phosphor will ask again at ${at}. Play, pause and skip still work for music playing in this browser.`;
  }
  const m = (err.message || '').toLowerCase();
  if (err.status === 403 && (err.reason === 'PREMIUM_REQUIRED' || m.includes('premium')))
    return 'That needs Spotify Premium.';
  if (err.status === 403 && m.includes('user') && m.includes('registered'))
    return 'This Spotify account is not on the app’s user list. Add it under User Management in the Spotify developer dashboard.';
  if (err.status === 404 && (err.reason === 'NO_ACTIVE_DEVICE' || m.includes('device')))
    return 'No Spotify device is active. Open Spotify somewhere, or pick “This browser” under devices.';
  if (err.status === 403 && err.reason === 'UNKNOWN') return 'Spotify refused that action on this device.';
  return `Spotify: ${err.message}`;
}
