// Spotify login: Authorization Code with PKCE, entirely in the browser.
// Only the public client ID is used here; the client secret never reaches the page.

const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const KEY = 'phosphor.auth.v1';
const PKCE = 'phosphor.pkce';

export const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
].join(' ');

export const clientId = () => window.PHOSPHOR?.clientId || '';
export const redirectUri = () => `${location.origin}/callback`;

function b64url(buf) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(len) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return b64url(bytes).slice(0, len);
}

function loadToken() {
  try {
    return JSON.parse(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

let tok = loadToken();
let refreshing = null;

// Another Phosphor tab refreshed, signed in or signed out: use its token, because Spotify may
// retire a refresh token once it has been used.
globalThis.addEventListener?.('storage', (e) => {
  if (e.key === KEY || e.key === null) tok = loadToken();
});

export const isLoggedIn = () => !!(tok && (tok.refresh || tok.access));

function store(d) {
  tok = {
    access: d.access_token,
    refresh: d.refresh_token || tok?.refresh || null,
    expires: Date.now() + (d.expires_in || 3600) * 1000,
    scope: d.scope || tok?.scope || '',
  };
  localStorage.setItem(KEY, JSON.stringify(tok));
}

export async function login() {
  if (!clientId()) throw new Error('No Spotify client ID is configured (config.js).');
  const verifier = randomString(64);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomString(16);
  sessionStorage.setItem(PKCE, JSON.stringify({ verifier, state }));
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId(),
    scope: SCOPES,
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });
  location.assign(`${AUTH_URL}?${params}`);
}

/** If this page load is Spotify's redirect back to /callback, finish the login. */
export async function handleCallback() {
  if (location.pathname !== '/callback') return false;
  const p = new URLSearchParams(location.search);
  let stash = null;
  try {
    stash = JSON.parse(sessionStorage.getItem(PKCE) || 'null');
  } catch {}
  sessionStorage.removeItem(PKCE);
  history.replaceState(null, '', '/');

  const err = p.get('error');
  if (err) throw new Error(err === 'access_denied' ? 'You declined the Spotify permission request.' : err);
  const code = p.get('code');
  if (!code) return false;
  if (!stash || stash.state !== p.get('state')) throw new Error('The login did not match this browser tab. Try again.');

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      client_id: clientId(),
      code_verifier: stash.verifier,
    }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error_description || d.error || `token exchange failed (${res.status})`);
  store(d);
  return true;
}

export function refresh() {
  if (refreshing) return refreshing;
  // One tab refreshes at a time; the others wait and then find the new token in storage.
  const exclusive = (fn) => (globalThis.navigator?.locks ? navigator.locks.request('phosphor.refresh', fn) : fn());
  const stale = tok?.access;
  refreshing = exclusive(async () => {
    tok = loadToken();
    if (!tok?.refresh) throw new Error('Not logged in');
    if (tok.access !== stale && Date.now() < tok.expires - 60_000) return;
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh, client_id: clientId() }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (d.error === 'invalid_grant' || res.status === 400) {
        logout();
        window.dispatchEvent(new Event('phosphor:logged-out'));
      }
      throw new Error(d.error_description || `token refresh failed (${res.status})`);
    }
    store(d);
  }).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function getToken() {
  if (!tok) throw new Error('Not logged in');
  if (!tok.access || Date.now() > tok.expires - 60_000) await refresh();
  return tok.access;
}

export function logout() {
  tok = null;
  localStorage.removeItem(KEY);
}
