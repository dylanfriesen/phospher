// Phosphor's small server: optional accounts (they carry templates and settings between devices) and the
// phone remote's relay. No dependencies. Everything on the page works without it.
//
//   node server.mjs                      serve on PORT (8090), data in DATA_DIR
//   node server.mjs reset <name>         set a new random password, printed once

import { createServer } from 'node:http';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const NAME = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{1,31}$/u;
export const DATA_KEYS = ['templates', 'looks', 'pins', 'stars', 'settings'];
const SESSION_MS = 180 * 864e5;
const MAX_USERS = 200, MAX_BODY = 300_000, MAX_VALUE = 250_000, MAX_SESSIONS = 20;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const sha = (s) => createHash('sha256').update(s).digest('hex');
const idOf = (name) => sha(name.normalize('NFKC').toLowerCase());
const token = () => randomBytes(24).toString('base64url');

class Oops extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** One JSON file per account, replaced atomically. */
class Store {
  constructor(dir) {
    this.dir = join(dir, 'users');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.users = new Map();
    this.sessions = new Map(); // sha(token) -> user id
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const u = JSON.parse(readFileSync(join(this.dir, f), 'utf8'));
      this.users.set(u.id, u);
      for (const s of Object.keys(u.sessions)) this.sessions.set(s, u.id);
    }
  }
  save(u) {
    const file = join(this.dir, `${u.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(u), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    this.users.set(u.id, u);
  }
  remove(u) {
    rmSync(join(this.dir, `${u.id}.json`), { force: true });
    for (const s of Object.keys(u.sessions)) this.sessions.delete(s);
    this.users.delete(u.id);
  }
}

// Password hashing is slow on purpose, so only a few run at once and the queue is short.
let hashing = 0;
async function hash(pass, salt) {
  if (hashing >= 4) throw new Oops(429, 'Busy, try again in a moment.');
  hashing++;
  try {
    return await new Promise((ok, no) => scrypt(pass.normalize('NFKC'), Buffer.from(salt, 'hex'), 32, SCRYPT, (e, k) => (e ? no(e) : ok(k))));
  } finally {
    hashing--;
  }
}
async function newPassword(u, pass) {
  u.salt = randomBytes(16).toString('hex');
  u.hash = (await hash(pass, u.salt)).toString('hex');
}

function body(req) {
  return new Promise((ok, no) => {
    let n = 0;
    const parts = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > MAX_BODY) {
        no(new Oops(413, 'Too much data.'));
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
        ok(v);
      } catch {
        no(new Oops(400, 'That request made no sense.'));
      }
    });
    req.on('error', no);
  });
}

export function createApp({ dir, now = Date.now }) {
  const store = new Store(dir);
  const tries = new Map(); // account id -> { n, until }
  const signups = [];
  const DUMMY = randomBytes(16).toString('hex');

  const session = (u) => {
    const t = token();
    const live = Object.entries(u.sessions).filter(([, s]) => s.at > now() - SESSION_MS).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SESSIONS - 1);
    for (const s of Object.keys(u.sessions)) if (!live.some(([k]) => k === s)) store.sessions.delete(s);
    u.sessions = Object.fromEntries([...live, [sha(t), { at: now() }]]);
    store.sessions.set(sha(t), u.id);
    store.save(u);
    return t;
  };
  const who = (req) => {
    const t = /^Bearer ([\w-]{20,64})$/.exec(req.headers.authorization || '')?.[1];
    const key = t && sha(t), u = key && store.users.get(store.sessions.get(key));
    const s = u?.sessions[key];
    if (!s || s.at < now() - SESSION_MS) throw new Oops(401, 'Please sign in again.');
    if (now() - s.at > 864e5) {
      s.at = now(); // in use: keep it alive
      store.save(u);
    }
    return { u, key };
  };
  /** Check a password, slowing down guesses per account whether or not it exists. */
  const check = async (name, pass) => {
    const id = idOf(name), t = tries.get(id);
    if (t && now() < t.until) throw new Oops(429, `Too many tries. Wait ${Math.ceil((t.until - now()) / 1000)} seconds.`);
    const n = (t?.n || 0) + 1; // counted before the slow part, so parallel guesses are counted too
    tries.set(id, { n, until: n >= 5 ? now() + Math.min(900, 5 * 2 ** (n - 5)) * 1000 : 0 });
    if (tries.size > 5000) tries.delete(tries.keys().next().value);
    const u = store.users.get(id);
    const got = await hash(pass, u?.salt || DUMMY);
    if (!u || !timingSafeEqual(got, Buffer.from(u.hash, 'hex'))) throw new Oops(403, 'That name and password don’t match.');
    tries.delete(id);
    return u;
  };
  const words = (b) => {
    const name = typeof b.name === 'string' ? b.name.trim() : '', pass = typeof b.password === 'string' ? b.password : '';
    if (!NAME.test(name)) throw new Oops(400, 'Names are 2 to 32 letters, numbers, dots, dashes or underscores.');
    goodPass(pass);
    return { name, pass };
  };
  const goodPass = (p) => {
    if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw new Oops(400, 'Passwords need 8 to 200 characters.');
  };

  // ---- phone remote: a screen and its phones share a random key; the server only passes messages between them.
  const rooms = new Map(); // sha(key) -> { screen, phones: Set, state }
  const roomKey = (k) => {
    if (typeof k !== 'string' || !/^[\w-]{22,64}$/.test(k)) throw new Oops(400, 'That remote link is incomplete.');
    return sha(k);
  };
  const say = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const tidy = (id) => {
    const r = rooms.get(id);
    if (r && !r.screen && !r.phones.size) rooms.delete(id);
  };
  const beat = setInterval(() => {
    for (const r of rooms.values()) for (const s of [r.screen, ...r.phones]) s?.write(': hi\n\n');
  }, 20000);
  beat.unref();

  function stream(req, res, url) {
    const id = roomKey(url.searchParams.get('k')), role = url.searchParams.get('role');
    if (role !== 'screen' && role !== 'phone') throw new Oops(400, 'Unknown role.');
    let r = rooms.get(id);
    if (!r) {
      if (rooms.size >= 200) throw new Oops(503, 'Too many remotes are open.');
      rooms.set(id, (r = { screen: null, phones: new Set(), state: null }));
    }
    if (role === 'phone' && r.phones.size >= 8) throw new Oops(429, 'Too many phones on this screen.');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    if (role === 'screen') {
      const old = r.screen;
      r.screen = res;
      if (old) {
        say(old, 'replaced', {}); // another tab took over; it must not reconnect and fight for it
        old.end();
      }
      say(res, 'phones', { n: r.phones.size });
      for (const p of r.phones) say(p, 'screen', { on: true });
    } else {
      r.phones.add(res);
      say(res, 'screen', { on: !!r.screen });
      if (r.state) say(res, 'state', r.state);
      if (r.screen) say(r.screen, 'phones', { n: r.phones.size });
    }
    res.on('close', () => {
      if (r.screen === res) {
        r.screen = null;
        r.state = null;
        for (const p of r.phones) say(p, 'screen', { on: false });
      } else if (r.phones.delete(res) && r.screen) say(r.screen, 'phones', { n: r.phones.size });
      tidy(id);
    });
  }

  const routes = {
    'GET /api/health': () => ({ ok: true }),
    'POST /api/signup': async (req) => {
      const { name, pass } = words(await body(req));
      while (signups.length && signups[0] < now() - 36e5) signups.shift();
      if (signups.length >= 20 || store.users.size >= MAX_USERS) throw new Oops(429, 'No new accounts right now. Try again later.');
      const id = idOf(name);
      if (store.users.has(id)) throw new Oops(409, 'That name is taken.');
      signups.push(now());
      const u = { id, name, made: now(), sessions: {}, data: {} };
      await newPassword(u, pass);
      if (store.users.has(id)) throw new Oops(409, 'That name is taken.'); // someone was faster while we hashed
      return { name, token: session(u) };
    },
    'POST /api/signin': async (req) => {
      const { name, pass } = words(await body(req));
      const u = await check(name, pass);
      return { name: u.name, token: session(u) };
    },
    'POST /api/signout': async (req) => {
      const { u, key } = who(req), { everywhere } = await body(req);
      for (const s of everywhere ? Object.keys(u.sessions) : [key]) {
        delete u.sessions[s];
        store.sessions.delete(s);
      }
      store.save(u);
      return { ok: true };
    },
    'POST /api/password': async (req) => {
      const { u } = who(req), b = await body(req);
      goodPass(b.next);
      await check(u.name, String(b.password || ''));
      await newPassword(u, b.next);
      for (const s of Object.keys(u.sessions)) store.sessions.delete(s);
      u.sessions = {};
      return { token: session(u) };
    },
    'POST /api/delete': async (req) => {
      const { u } = who(req), b = await body(req);
      await check(u.name, String(b.password || ''));
      store.remove(u);
      return { ok: true };
    },
    'GET /api/data': (req) => {
      const { u } = who(req);
      return { name: u.name, data: u.data };
    },
    'POST /api/data': async (req) => {
      const { u } = who(req), { key, value, base } = await body(req);
      if (!DATA_KEYS.includes(key) || !value || typeof value !== 'object') throw new Oops(400, 'Unknown data.');
      if (JSON.stringify(value).length > MAX_VALUE) throw new Oops(413, 'That is too much to keep.');
      const rev = u.data[key]?.rev || 0;
      if (rev !== (base || 0)) throw new Oops(409, 'Changed on another device.', { current: u.data[key] });
      u.data[key] = { rev: rev + 1, value };
      store.save(u);
      return { rev: rev + 1 };
    },
    'POST /api/remote/send': async (req) => {
      const { k, msg } = await body(req), r = rooms.get(roomKey(k));
      if (!r?.screen) throw new Oops(404, 'The screen is not connected.');
      say(r.screen, 'msg', msg ?? null);
      return { ok: true };
    },
    'POST /api/remote/state': async (req) => {
      const { k, state } = await body(req), r = rooms.get(roomKey(k));
      if (!r?.screen) throw new Oops(404, 'Not connected.');
      if (state && typeof state === 'object') {
        r.state = { ...r.state, ...state };
        for (const p of r.phones) say(p, 'state', state);
      }
      return { ok: true };
    },
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const reply = (status, data) => {
      if (res.headersSent) return res.end();
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.method === 'POST' && !/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Oops(415, 'Send JSON.');
      if (req.method === 'GET' && url.pathname === '/api/remote/stream') return stream(req, res, url);
      const fn = routes[`${req.method} ${url.pathname}`];
      if (!fn) throw new Oops(404, 'Nothing here.');
      reply(200, await fn(req));
    } catch (e) {
      if (!(e instanceof Oops)) console.error(e);
      reply(e.status || 500, { error: e instanceof Oops ? e.message : 'Something went wrong.', ...e.extra });
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 20000;
  server.on('close', () => clearInterval(beat));
  return { server, store };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const dir = process.env.DATA_DIR || './data';
  if (process.argv[2] === 'reset') {
    const store = new Store(dir), u = store.users.get(idOf(process.argv[3] || ''));
    if (!u) {
      console.error('No account with that name.');
      process.exit(1);
    }
    const pass = randomBytes(9).toString('base64url');
    await newPassword(u, pass);
    u.sessions = {};
    store.save(u);
    console.log(`New password for ${u.name}: ${pass}\nRestart the server so it takes effect.`);
  } else {
    const { server } = createApp({ dir });
    server.listen(Number(process.env.PORT) || 8090, () => console.log('ready'));
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
  }
}
