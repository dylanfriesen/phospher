// The accounts and remote server, over real HTTP on a free port with a throwaway data folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/accounts/server.mjs';

const dir = mkdtempSync(join(tmpdir(), 'phosphor-'));
let base, app, skew = 0;
const start = async () => {
  app = createApp({ dir, now: () => Date.now() + skew });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}/api`;
};
before(start);
after(() => {
  app.server.closeAllConnections();
  app.server.close();
  rmSync(dir, { recursive: true, force: true });
});
const call = async (path, data, tok, method = data ? 'POST' : 'GET') => {
  const r = await fetch(base + path, { method, headers: { ...(data && { 'Content-Type': 'application/json' }), ...(tok && { Authorization: `Bearer ${tok}` }) }, body: data && JSON.stringify(data) });
  return { status: r.status, ...(await r.json()) };
};

test('accounts: sign up, sign in, keep data, survive a restart, delete', async () => {
  const a = await call('/signup', { name: 'Robin', password: 'correct horse' });
  assert.equal(a.status, 200);
  assert.equal((await call('/signup', { name: 'robin', password: 'another one' })).status, 409);
  assert.equal((await call('/signup', { name: '../x', password: 'long enough' })).status, 400);
  assert.equal((await call('/signup', { name: 'Sam', password: 'short' })).status, 400);
  assert.equal((await call('/data')).status, 401);
  assert.equal((await call('/data', null, 'x'.repeat(32))).status, 401);

  assert.equal((await call('/data', { key: 'templates', value: [{ name: 'A' }] }, a.token)).rev, 1);
  const clash = await call('/data', { key: 'templates', value: [], base: 0 }, a.token);
  assert.deepEqual([clash.status, clash.current.rev], [409, 1]);
  assert.equal((await call('/data', { key: '__proto__', value: {} }, a.token)).status, 400);
  assert.equal((await call('/data', { key: 'looks', value: ['x'.repeat(260000)] }, a.token)).status, 413);

  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
  const disk = readdirSync(join(dir, 'users')).map((f) => readFileSync(join(dir, 'users', f), 'utf8')).join('');
  assert.ok(!disk.includes(a.token) && !disk.includes('correct horse'), 'no secrets in the clear on disk');
  await start();
  assert.deepEqual((await call('/data', null, a.token)).data.templates.value, [{ name: 'A' }]);

  const b = await call('/signin', { name: 'ROBIN', password: 'correct horse' });
  const c = await call('/password', { password: 'correct horse', next: 'battery staple' }, b.token);
  assert.equal((await call('/data', null, a.token)).status, 401, 'a new password signs other devices out');
  assert.equal((await call('/data', null, c.token)).status, 200);
  assert.equal((await call('/delete', { password: 'wrong wrong' }, c.token)).status, 403);
  assert.equal((await call('/delete', { password: 'battery staple' }, c.token)).status, 200);
  assert.equal((await call('/data', null, c.token)).status, 401);
  assert.equal(readdirSync(join(dir, 'users')).length, 0);
});

test('accounts: guessing gets slow, also in parallel, and sessions run out', async () => {
  const a = await call('/signup', { name: 'Kim', password: 'correct horse' });
  for (let i = 0; i < 5; i++) assert.equal((await call('/signin', { name: 'Kim', password: `wrong pass ${i}` })).status, 403);
  assert.equal((await call('/signin', { name: 'Kim', password: 'correct horse' })).status, 429);
  skew += 60_000;
  assert.equal((await call('/signin', { name: 'Kim', password: 'correct horse' })).status, 200);
  const many = await Promise.all(Array.from({ length: 12 }, (_, i) => call('/signin', { name: 'Kim', password: `guess guess ${i}` })));
  assert.ok(many.filter((r) => r.status === 403).length <= 5);
  skew += 181 * 864e5;
  assert.equal((await call('/data', null, a.token)).status, 401);
});

test('remote: messages reach only the screen with the same key', async () => {
  const listen = async (role, k) => {
    const ctl = new AbortController(), got = [];
    const r = await fetch(`${base}/remote/stream?role=${role}&k=${k}`, { signal: ctl.signal });
    (async () => {
      let s = '';
      try {
        for await (const c of r.body.pipeThrough(new TextDecoderStream())) {
          s += c;
          for (let i; (i = s.indexOf('\n\n')) >= 0; s = s.slice(i + 2)) {
            const m = /^event: (.*)\ndata: (.*)$/.exec(s.slice(0, i));
            if (m) got.push([m[1], JSON.parse(m[2])]);
          }
        }
      } catch {}
    })();
    return { got, stop: () => ctl.abort(), status: r.status };
  };
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const k1 = 'a'.repeat(22), k2 = 'b'.repeat(22);
  const s1 = await listen('screen', k1), s2 = await listen('screen', k2);
  await call('/remote/state', { k: k1, state: { mode: 'polar' } });
  const p = await listen('phone', k1);
  await call('/remote/send', { k: k1, msg: { do: 'next' } });
  await settle();
  assert.deepEqual(p.got, [['screen', { on: true }], ['state', { mode: 'polar' }]]);
  assert.deepEqual(s1.got.filter((m) => m[0] === 'msg'), [['msg', { do: 'next' }]]);
  assert.ok(!s2.got.some((m) => m[0] === 'msg'));
  assert.equal((await listen('screen', 'short')).status, 400);
  const again = await listen('screen', k1);
  await settle();
  assert.equal(s1.got.at(-1)[0], 'replaced');
  again.stop();
  await settle();
  assert.deepEqual(p.got.at(-1), ['screen', { on: false }]);
  assert.equal((await call('/remote/send', { k: k1, msg: {} })).status, 404);
  p.stop();
  s2.stop();
});

test('sync: two devices end up with everything, edits and deletions travel, clashes merge', async () => {
  const mem = (d = {}) => ({ d, getItem: (k) => d[k] ?? null, setItem: (k, v) => void (d[k] = String(v)), removeItem: (k) => void delete d[k] });
  globalThis.localStorage ??= mem();
  const { Account } = await import('../web/js/account.js');
  const T = 'phosphor.templates.v1';
  const device = (list, own) => {
    const store = mem({ [T]: JSON.stringify(list) });
    const dev = { store, own, names: () => JSON.parse(store.d[T]).map((t) => t.name).sort().join(), put: (l) => store.setItem(T, JSON.stringify(l)), list: () => JSON.parse(store.d[T]) };
    dev.acc = new Account({ store, setup: () => dev.own, apply: (s) => Object.assign(dev.own, s), fetcher: (u, o) => fetch(base.replace('/api', '') + u, o) });
    return dev;
  };
  const t = (name, saved = 1) => ({ name, saved, values: {} });
  const a = device([t('One')], { mode: 'polar', speed: 0.2, delay: 200 }), b = device([t('Two')], { mode: 'xy', speed: 0.9, delay: 0 });
  await a.acc.enter('new', 'Alex', 'correct horse');
  await b.acc.enter('in', 'alex', 'correct horse');
  assert.equal(b.names(), 'One,Two');
  assert.deepEqual([b.own.mode, b.own.speed, b.own.delay], ['polar', 0.2, 0], 'dials come along, the speaker delay does not');
  await a.acc.sync();
  assert.equal(a.names(), 'One,Two');
  a.put(a.list().filter((x) => x.name !== 'One'));
  a.own.speed = 0.7;
  await a.acc.sync();
  await b.acc.sync();
  assert.equal(b.names(), 'Two', 'a deletion travels');
  assert.equal(b.own.speed, 0.2, 'dials do not move by themselves');
  await b.acc.sync({ settings: true });
  assert.equal(b.own.speed, 0.7);
  a.put([...a.list(), t('Three')]);
  b.put([...b.list(), t('Four')]);
  await Promise.all([a.acc.sync(), b.acc.sync()]);
  await a.acc.sync();
  await b.acc.sync();
  assert.equal(a.names(), 'Four,Three,Two');
  assert.equal(b.names(), 'Four,Three,Two');
  await a.acc.leave(true);
  await assert.rejects(b.acc.sync());
  assert.equal(b.acc.me, null);
  assert.equal(b.names(), 'Four,Three,Two', 'signing out keeps everything here');
});
