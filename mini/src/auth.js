// PKCE login and token storage. No client secret is ever read or used.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const REDIRECT_URI = 'http://127.0.0.1:8000/callback';
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing';

const CONFIG_DIR = join(homedir(), '.config', 'phosphor-mini');
const TOKEN_FILE = join(CONFIG_DIR, 'token.json');
const ENV_FILE = join(homedir(), 'scope', '.env');

export const NOT_LOGGED_IN = 'not logged in: run `phosphor-mini login`';

export class AuthError extends Error {}

function clientId() {
  let text;
  try {
    text = readFileSync(ENV_FILE, 'utf8');
  } catch {
    throw new AuthError(`cannot read ${ENV_FILE}`);
  }
  // Only this one key is extracted; nothing else in the file is kept.
  const m = text.match(/^[ \t]*(?:export[ \t]+)?SPOTIFY_CLIENT_ID[ \t]*=[ \t]*(.*)$/m);
  const id = m?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  if (!id) throw new AuthError(`SPOTIFY_CLIENT_ID is not set in ${ENV_FILE}`);
  return id;
}

export function hasToken() {
  return existsSync(TOKEN_FILE);
}

function loadToken() {
  try {
    const t = JSON.parse(readFileSync(TOKEN_FILE, 'utf8'));
    if (t && typeof t.refresh === 'string') return t;
  } catch {
    // missing or corrupt: treated as logged out
  }
  return null;
}

function saveToken(token) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  chmodSync(CONFIG_DIR, 0o700);
  const tmp = `${TOKEN_FILE}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(token), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, TOKEN_FILE);
}

async function tokenRequest(params) {
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new AuthError('network error reaching Spotify');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const err = new AuthError(`token request failed: ${body.error_description || body.error || res.status}`);
    err.code = body.error;
    throw err;
  }
  return body;
}

function toToken(body, previousRefresh) {
  return {
    access: body.access_token,
    refresh: body.refresh_token || previousRefresh,
    expires: Date.now() + (body.expires_in ?? 3600) * 1000,
  };
}

let refreshing = null;

async function refresh(token) {
  try {
    const body = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: token.refresh,
      client_id: clientId(),
    });
    const next = toToken(body, token.refresh);
    saveToken(next);
    return next;
  } catch (err) {
    if (err.code !== 'invalid_grant') throw err;
    // Another process (TUI vs. CLI) may have rotated the refresh token first.
    const current = loadToken();
    if (current && current.refresh !== token.refresh) return current;
    throw new AuthError('run: phosphor-mini login');
  }
}

/** A usable access token; refreshes within 60 s of expiry or when forced. */
export async function accessToken(force = false) {
  const token = loadToken();
  if (!token) throw new AuthError(NOT_LOGGED_IN);
  if (!force && token.access && token.expires - Date.now() > 60000) return token.access;
  refreshing ??= refresh(token).finally(() => {
    refreshing = null;
  });
  return (await refreshing).access;
}

function readLine(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(prompt, (line) => {
      answered = true;
      rl.close();
      resolve(line);
    });
    rl.on('close', () => {
      if (!answered) resolve('');
    });
  });
}

export async function login() {
  const id = clientId();
  const verifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const url = `${AUTHORIZE_URL}?${new URLSearchParams({
    client_id: id,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  })}`;

  console.log(`\n${url}\n`);
  console.log(
    'Open this, approve, and the browser will land on a page that fails to load. Copy that whole address and paste it here.',
  );
  const input = (await readLine('> ')).trim();
  if (!input) throw new AuthError('nothing pasted; login cancelled');

  let code = input;
  if (/^https?:\/\/|[?&]code=|[?&]error=/.test(input)) {
    const query = new URL(input, REDIRECT_URI).searchParams;
    if (query.has('state') && query.get('state') !== state) {
      throw new AuthError('state mismatch: that address is from a different login attempt');
    }
    if (query.has('error')) throw new AuthError(`Spotify refused: ${query.get('error')}`);
    code = query.get('code');
    if (!code) throw new AuthError('no code in that address');
  }

  const body = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: id,
    code_verifier: verifier,
  });
  saveToken(toToken(body));
  console.log('logged in.');
}
