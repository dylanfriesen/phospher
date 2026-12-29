// Thin Spotify Web API client: auth header, one retry on 401/429, typed errors.

import { getToken, refresh } from './auth.js';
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

export async function api(path, { method = 'GET', body, query, retry401 = true, retry429 = true } = {}) {
  const url = new URL(path.startsWith('http') ? path : BASE + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));

  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });

  if (res.status === 401 && retry401) {
    await refresh();
    return api(path, { method, body, query, retry401: false, retry429 });
  }
  if (res.status === 429 && retry429) {
    const wait = Math.min(10, Number(res.headers.get('Retry-After')) || 1);
    await sleep(wait * 1000);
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
