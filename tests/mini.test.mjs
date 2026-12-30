// phosphor-mini as separate processes against a fake Spotify. Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = new URL('../mini/src/api.js', import.meta.url).href;

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'phosphor-mini-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.config', 'phosphor-mini'), { recursive: true });
  const log = join(home, 'calls');
  writeFileSync(log, '');
  const run = (call, reply) => new Promise((ok) => {
    const code = `
      import fs from 'node:fs';
      globalThis.fetch = async (u, o) => { fs.appendFileSync(${JSON.stringify(log)}, o.method + '\\n'); const r = ${JSON.stringify(reply)};
        return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers }); };
      const api = await import(${JSON.stringify(API)});
      try { console.log(JSON.stringify(await api.${call}())); } catch (e) { console.log(JSON.stringify({ error: e.message, status: e.status })); }`;
    const file = join(home, 'run.mjs');
    writeFileSync(file, code);
    execFile(process.execPath, [file], { env: { ...process.env, HOME: home, USERPROFILE: home } }, (e, out, err) => out ? ok(JSON.parse(out)) : ok({ error: 'crash: ' + err }));
  });
  writeFileSync(join(home, '.config', 'phosphor-mini', 'token.json'), JSON.stringify(TOKEN));
  return { run, calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const TOKEN = { access: 'a', refresh: 'r', expires: Date.now() + 3.6e6 };
const playing = { status: 200, body: { is_playing: true, progress_ms: 1000, item: { name: 'Song', duration_ms: 200000 } } };

test('mini: quick repeat runs share one answer, and a command clears it', async (t) => {
  const { run, calls } = setup(t);
  assert.equal((await run('getPlayerShared', playing)).item.name, 'Song');
  const again = await run('getPlayerShared', playing);
  assert.ok(again.progress_ms > 1000 && again.progress_ms < 6000);
  assert.deepEqual(calls(), ['GET']);
  await run('next', { status: 204 });
  await run('getPlayerShared', playing);
  assert.deepEqual(calls(), ['GET', 'POST', 'GET']);
});

test('mini: once Spotify says wait, later runs send nothing', async (t) => {
  const { run, calls } = setup(t);
  const limited = { status: 429, headers: { 'Retry-After': '60' } };
  assert.equal((await run('getPlayerShared', limited)).status, 429);
  for (let i = 0; i < 3; i++) assert.match((await run('getPlayerShared', playing)).error, /limiting requests/);
  assert.deepEqual(calls(), ['GET']);
});
