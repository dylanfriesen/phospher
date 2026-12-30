// Checks for the parts of the page that need no browser. Run: node --test tests/*.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= {};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
};

const S = await import('../web/js/settings.js');
const { DropDetector } = await import('../web/js/drop.js');
const { TIPS } = await import('../web/js/tips.js');
const { SignalBuffer, AudioInput, BandDelay } = await import('../web/js/audio.js');
const { ScopeEngine } = await import('../web/js/scope.js');
const { Player } = await import('../web/js/player.js');
const { matches } = await import('../web/js/library.js');
const { api, rateLimitedFor } = await import('../web/js/api.js');

beforeEach(() => store.clear());

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const quiet = { bass: 0, beat: 0, hit: 0 };

function sine(buf, seconds, hz = 220) {
  const n = Math.round(buf.sampleRate * seconds);
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / buf.sampleRate);
    r[i] = 0.5 * Math.cos((2 * Math.PI * hz * i) / buf.sampleRate);
  }
  buf.write(l, r);
}

test('every number setting has a range that holds its default', () => {
  for (const [k, v] of Object.entries(S.DEFAULTS)) {
    if (typeof v !== 'number' || k === 'smooth') continue;
    assert.ok(S.RANGES[k], `${k} has no range`);
    assert.ok(v >= S.RANGES[k][0] && v <= S.RANGES[k][1], k);
  }
});

test('every control has a tip, and tips name real modes', () => {
  assert.deepEqual(Object.keys(TIPS).sort(), Object.keys(S.DEFAULTS).filter((k) => k !== 'mode').sort());
  for (const [k, t] of Object.entries(TIPS)) {
    assert.ok(t.text.length > 20 && t.text.length <= 110, `${k}: ${t.text.length} characters`);
    for (const m of t.modes || []) assert.ok(S.MODES.some((x) => x.id === m), k);
  }
});

test('starters and presets pass through sanitize unchanged', () => {
  for (const t of [...S.STARTERS, ...S.PRESETS]) assert.deepEqual(S.sanitize(t.values), t.values, t.name);
});

test('shared links: a round trip keeps the setup, hostile values are pulled into range', () => {
  const setup = S.STARTERS[0].values;
  assert.ok(S.sameSetup(S.decodeSetup(S.encodeSetup(setup)), setup));
  const bad = S.decodeSetup(b64({ symmetry: 1e6, tau: -5, intensity: 1e30, mode: 'nope', smooth: 3, extra: 1 }));
  assert.deepEqual(bad, { symmetry: 8, tau: 1, intensity: 3, mode: 'xy' });
  assert.deepEqual(S.decodeLook(b64({ bloom: 1e9, gratStyle: 'nope', symmetry: 4 })), { bloom: 2.5 });
  assert.equal(S.decodeSetup('%%%'), null);
});

test('links made while XY was the default still open in XY', () => {
  assert.equal(S.decodeSetup(b64({ bloom: 1 })).mode, 'xy');
  assert.equal(S.decodeSetup(S.encodeSetup({ ...S.DEFAULTS })).mode, S.DEFAULTS.mode);
});

test('the basic start happens once and keeps the old setup as a template', () => {
  const busy = { ...S.DEFAULTS, ...S.STARTERS[0].values, ultraLayout: 'three' };
  store.set('phosphor.settings.v1', JSON.stringify(busy));
  Object.assign(S.settings, busy);
  S.startBasic();
  assert.ok(S.sameSetup(S.settings, {}));
  assert.equal(S.settings.ultraLayout, 'three');
  assert.equal(S.templates().length, 1);
  assert.ok(S.sameSetup(S.templates()[0].values, busy));
  Object.assign(S.settings, busy);
  S.startBasic();
  assert.equal(S.settings.symmetry, busy.symmetry);
  Object.assign(S.settings, S.DEFAULTS);
});

test('every mode draws finite points, and never more than its buffer holds', () => {
  for (const mode of ['xy', 'phase', 'sweep', 'polar', 'spectrum', 'tunnel'])
    for (const extra of [{}, { symmetry: 8, echo: 1, echoMode: 'steady', smooth: 8, dual: true, timeDiv: 20 }, { timeDiv: 0.05, mag10: true }]) {
      const buf = new SignalBuffer();
      sine(buf, 2.5);
      const eng = new ScopeEngine(buf);
      const s = { ...S.DEFAULTS, ...extra, mode };
      eng.frame(1 / 60, s, null, quiet, 1);
      const [f] = eng.frame(1 / 60, s, null, quiet, 1.02);
      const r = mode === 'tunnel' ? f.extras[0] : f; // the tunnel is all extra rings
      assert.ok(r.count > 10, `${mode} drew ${r.count}`);
      assert.ok(r.count * 2 <= r.points.length, `${mode} overflowed`);
      for (let i = 0; i < r.count * 2; i++) assert.ok(Number.isFinite(r.points[i]), `${mode} point ${i}`);
    }
});

test('XY frames join up without redrawing the last sample', () => {
  const buf = new SignalBuffer();
  sine(buf, 1);
  const eng = new ScopeEngine(buf);
  const s = { ...S.DEFAULTS, mode: 'xy', autoGain: false, smooth: 4 };
  const pts = (r) => Array.from({ length: r.count }, (_, i) => `${r.points[i * 2]},${r.points[i * 2 + 1]}`);
  eng.frame(1 / 60, s, null, quiet, 1);
  const a = pts(eng.frame(1 / 60, s, null, quiet, 1.02)[0]);
  const b = pts(eng.frame(1 / 60, s, null, quiet, 1.04)[0]);
  assert.equal(b[0], a.at(-1));
  assert.ok(!a.includes(b[1]));
});

test('polling looks again right after the song should end', () => {
  globalThis.document ??= { hidden: false };
  const p = new Player();
  const at = performance.now();
  Object.assign(p.state, { track: { uri: 'x' }, paused: false, duration: 100_000, position: 98_500, at });
  assert.ok(Math.abs(p.nextPoll() - 1750) < 50);
  p.state.position = 99_990; // never faster than once a second
  assert.equal(p.nextPoll(), 1000);
  p.state.position = 5000;
  assert.equal(p.nextPoll(), 2500);
  p.state.paused = true;
  assert.equal(p.nextPoll(), 2500);
});

test('pause sends pause and play sends play to another device', async () => {
  const auth = await import('../web/js/auth.js');
  store.set('phosphor.auth.v1', JSON.stringify({ access: 'a', refresh: 'r', expires: Date.now() + 3.6e6 }));
  globalThis.fetch = async () => new Response(JSON.stringify({ access_token: 'b', expires_in: 3600 }));
  await auth.refresh();
  const sent = [];
  globalThis.fetch = async (u) => (sent.push(new URL(u).pathname.split('/').pop()), new Response(null, { status: 204 }));
  const p = new Player();
  Object.assign(p.state, { track: { uri: 'x' }, deviceId: 'd', paused: false });
  await p.togglePlay();
  await p.togglePlay();
  clearTimeout(p.timer);
  assert.deepEqual(sent, ['pause', 'play']);
});

test('find ignores case, accents and word order', () => {
  assert.ok(matches('Déjà Vu Beyoncé', 'beyonce deja'));
  assert.ok(!matches('Glass Harbor', 'glass tide'));
});

test('a long Retry-After stops every request instead of retrying early', async () => {
  store.set('phosphor.auth.v1', JSON.stringify({ access: 'a', refresh: 'r', expires: Date.now() + 3.6e6 }));
  const auth = await import('../web/js/auth.js');
  globalThis.fetch = async () => new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }));
  await auth.refresh();
  let calls = 0;
  globalThis.fetch = async () => (calls++, new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }));
  await assert.rejects(api('/me'), { status: 429 });
  await assert.rejects(api('/me'), { status: 429 });
  assert.equal(calls, 1);
  assert.ok(rateLimitedFor() > 25_000);
});

test('without a readable Retry-After, waits grow, survive a reload and clear on success', async () => {
  const real = Date.now;
  let now = real() + 1e6, calls = 0;
  Date.now = () => now;
  try {
    const { api, rateLimitedFor } = await import('../web/js/api.js?fresh');
    store.set('phosphor.auth.v1', JSON.stringify({ access: 'a', refresh: 'r', expires: now + 1e9 }));
    const auth = await import('../web/js/auth.js');
    globalThis.fetch = async () => new Response(JSON.stringify({ access_token: 'a', expires_in: 1e6 }));
    await auth.refresh();
    const waits = [];
    globalThis.fetch = async () => (calls++, new Response('{}', { status: 429 }));
    for (let i = 0; i < 7; i++) {
      await assert.rejects(api('/me', { retry429: false }), { status: 429 });
      waits.push(Math.round(rateLimitedFor() / 1000));
      now += rateLimitedFor() + 1;
    }
    assert.deepEqual(waits, [5, 15, 45, 135, 405, 900, 900]);
    now -= 500_000;
    const again = await import('../web/js/api.js?reloaded');
    await assert.rejects(again.api('/me'), { status: 429 });
    assert.equal(calls, 7);
    now += 500_000;
    globalThis.fetch = async () => new Response('{"ok":true}');
    await again.api('/me');
    assert.equal(again.rateLimitedFor(), 0);
    assert.equal(store.has('phosphor.limit.v1'), false);
  } finally {
    Date.now = real;
  }
});

test('one kick is one hit at any screen refresh rate', () => {
  for (const hz of [60, 75, 120, 144, 180, 240]) {
    const a = new AudioInput(new SignalBuffer());
    let now = 0;
    const real = performance.now;
    performance.now = () => now * 1000;
    try {
      a.ctx = { sampleRate: 48000 };
      a.freq = new Uint8Array(1024);
      // A kick every 500 ms whose level rises over 40 ms, as the analyser's window slides onto it.
      const an = { fftSize: 2048, getByteFrequencyData: (f) => {
        const t = now % 0.5;
        f.fill(20);
        f.fill(20 + 200 * Math.min(1, t / 0.04) * Math.exp(-Math.max(0, t - 0.04) * 9), 0, 12);
      } };
      a.nodes = { an };
      let hits = 0;
      for (let i = 0; i < hz * 6; i++, now += 1 / hz) hits += a.update(1 / hz).hit > 0;
      assert.ok(hits >= 11 && hits <= 13, `${hz} Hz: ${hits} hits for 12 kicks`);
    } finally {
      performance.now = real;
    }
  }
});

test('drop detector: calm in the quiet part, tense in the build-up, fires once as the drop lands, at any volume', () => {
  const sr = 48000;
  let seed = 3;
  const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;
  const x = Float32Array.from({ length: sr * 20 }, (_, i) => {
    const t = i / sr, sin = (f) => Math.sin(2 * Math.PI * f * t);
    if (t < 6 || t >= 15) return 0.08 * sin(220) + 0.05 * sin(330); // a pad
    if (t < 10) return 0.08 * sin(220) + 0.05 * (t - 6) * noise(); // a riser
    return 0.45 * sin(55) + 0.12 * noise() + 0.15 * sin(440); // the drop
  });
  for (const volume of [1, 0.1]) {
    const d = new DropDetector(), at = {}, fired = [];
    const read = (i) => x[i] * volume;
    for (let k = 0; k < 1200; k++) {
      d.update({ sampleRate: sr, L: read, R: read }, k * 800, (k + 1) * 800, 1 / 60);
      if (d.fired) fired.push(k / 60);
      if (k % 60 === 59) at[(k + 1) / 60] = [d.level, d.build];
    }
    assert.ok(at[5][0] < 0.1 && at[5][1] < 0.2, `quiet ${at[5]}`);
    assert.ok(at[10][0] < 0.2 && at[10][1] > 0.6, `build ${at[10]}`);
    assert.ok(at[12][0] > 0.8 && at[15][0] > 0.8, `drop ${at[12]}`);
    assert.ok(at[19][0] < 0.1, `after ${at[19]}`);
    assert.equal(fired.length, 1);
    assert.ok(fired[0] >= 10 && fired[0] < 10.3, `fired at ${fired[0]}`);
  }
});

test('Polar speed: turning it down makes the line move slower, without flattening it', () => {
  const run = (speed) => {
    const sr = 48000, buf = new SignalBuffer(), engine = new ScopeEngine(buf);
    const st = { ...S.DEFAULTS, mode: 'polar', speed };
    let last = null, moved = 0, size = 0, frames = 0, t = 0;
    for (let f = 0; f < 360; f++) {
      const x = Float32Array.from({ length: sr / 120 }, () => { t += 1 / sr; return 0.3 * Math.sin(2 * Math.PI * (110 + 9 * Math.sin(t)) * t) + 0.2 * Math.sin(2 * Math.PI * 277 * t); });
      buf.write(x, x);
      const [r] = engine.frame(1 / 120, st, {}, quiet, f / 120, [{ mode: 'polar', divs: 10 }]);
      const radii = Float32Array.from({ length: r.count }, (_, i) => Math.hypot(r.points[2 * i], r.points[2 * i + 1]));
      if (f > 120 && last?.length === radii.length) {
        let d = 0, z = 0;
        radii.forEach((v, i) => { d += Math.abs(v - last[i]); z += Math.abs(v - 0.58); });
        moved += d / radii.length; size += z / radii.length; frames++;
      }
      last = radii;
    }
    return [moved / frames, size / frames];
  };
  const [live, liveSize] = run(1), [half, halfSize] = run(0.5), [slow, slowSize] = run(0);
  assert.ok(half < live * 0.5 && slow < half * 0.7);
  assert.ok(halfSize > liveSize * 0.6 && slowSize > liveSize * 0.6);
});

test('Polar speed is one setting for every template', () => {
  S.set('speed', 0.2);
  for (const t of S.STARTERS) {
    S.applyTemplate({ ...t.values, speed: 0.9 }); // even one saved with a speed of its own
    assert.equal(S.settings.speed, 0.2, t.name);
  }
  assert.ok(!('speed' in S.snapshot()));
  Object.assign(S.settings, S.DEFAULTS);
});

test('Polar grows with a beat at once, however slow the lines are', () => {
  for (const speed of [1, 0.5, 0]) {
    const sr = 48000, buf = new SignalBuffer(), engine = new ScopeEngine(buf);
    const st = { ...S.DEFAULTS, mode: 'polar', speed, autoGain: false };
    let quietSize = 0, late = null, n = 0;
    for (let f = 0; f < 240 && late === null; f++) {
      const x = Float32Array.from({ length: sr / 120 }, () => (n++ < sr ? 0.02 : 0.3) * Math.sin((2 * Math.PI * 220 * n) / sr)); // loud after 1 s
      buf.write(x, x);
      const [r] = engine.frame(1 / 120, st, {}, quiet, f / 120, [{ mode: 'polar', divs: 10 }]);
      let size = 0;
      for (let i = 0; i < r.count; i++) size = Math.max(size, Math.abs(Math.hypot(r.points[2 * i], r.points[2 * i + 1]) - 0.58));
      if (f === 110) quietSize = size;
      if (f > 120 && size > quietSize * 5) late = (f - 119) / 120;
    }
    assert.ok(late !== null && late < 0.07, `speed ${speed}: ${late} s late`);
  }
});

test('Delay holds the picture and the beats back by the same time', () => {
  const buf = new SignalBuffer();
  let end = 0;
  for (let f = 0; f < 200; f++) {
    buf.write(new Float32Array(480), new Float32Array(480));
    [, end] = buf.advance(0.01, 200);
  }
  assert.ok(Math.abs((buf.w - end) / 48000 - 0.225) < 0.01);
  const d = new BandDelay(), seen = [];
  for (let f = 0; f < 60; f++) if (d.next({ bass: 0, beat: 0, hit: f === 10 ? 1 : 0 }, f / 100, 200).hit) seen.push(f);
  assert.deepEqual(seen.map((x) => Math.abs(x - 30) <= 1), [true]);
});

test('spectrum: a tone lights its own band, at any volume, and silence is flat', async () => {
  const { Spectrum } = await import('../web/js/spectrum.js');
  for (const [hz, volume] of [[60, 0.5], [1000, 0.5], [1000, 0.02], [8000, 0.3]]) {
    const buf = new SignalBuffer(), sp = new Spectrum(), n = 48000, x = Float32Array.from({ length: n }, (_, i) => volume * Math.sin((2 * Math.PI * hz * i) / 48000));
    buf.write(x, x);
    for (let i = 0; i < 60; i++) sp.update(buf, buf.w - 10, 64, 0.5, 1 / 60);
    const best = sp.level.indexOf(Math.max(...sp.level)), f = 32 * 2 ** ((Math.log2(500) * (best + 0.5)) / 64);
    assert.ok(Math.abs(Math.log2(f / hz)) < 0.2, `${hz} Hz showed at ${f.toFixed(0)}`);
    assert.ok(sp.level[best] > 0.9);
  }
  const buf = new SignalBuffer(), sp = new Spectrum();
  buf.write(new Float32Array(9000), new Float32Array(9000));
  for (let i = 0; i < 60; i++) sp.update(buf, 8000, 64, 0.5, 1 / 60);
  assert.ok(Math.max(...sp.level) === 0);
});

test('Rotation and Spin turn the picture in every mode that can turn', () => {
  const draw = (mode, extra) => {
    const buf = new SignalBuffer(), eng = new ScopeEngine(buf);
    sine(buf, 2.5);
    const s = { ...S.DEFAULTS, mode, specStyle: 'ring', ...extra };
    let f;
    for (let i = 0; i < 5; i++) [f] = eng.frame(1 / 60, s, { sample: () => new Float32Array([0.5, 0, 0, 0.5]), reveal: () => 1 }, quiet, 1 + i / 60);
    const r = f.extras?.[0] && mode === 'tunnel' ? f.extras[0] : f;
    return [...r.points.slice(0, 400)].filter((v) => Math.abs(v) < 1e5);
  };
  const moved = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > 0.01);
  for (const mode of ['xy', 'phase', 'polar', 'cover', 'spectrum', 'tunnel']) {
    assert.ok(!moved(draw(mode, {}), draw(mode, {})), `${mode} is steady`);
    assert.ok(moved(draw(mode, {}), draw(mode, { rotation: 60 })), `${mode} ignores Rotation`);
    assert.ok(moved(draw(mode, {}), draw(mode, { spin: 1 })), `${mode} ignores Spin`);
  }
});

test('lyrics: timing tags, offsets, breaks and the line at a moment', async () => {
  const { parseLrc, lineAt, plainTitle, Lyrics } = await import('../web/js/lyrics.js');
  const l = parseLrc('[ar:x]\n[00:10.50] one\r\n[00:12.00][00:20.00] two <00:12.5>more\n[00:15.00] ♪\nplain');
  assert.deepEqual(l.map((x) => [x.t, x.text]), [[10500, 'one'], [12000, 'two more'], [15000, ''], [20000, 'two more']]);
  assert.deepEqual([0, 10500, 14000, 99999].map((t) => lineAt(l, t)), [-1, 0, 1, 3]);
  assert.equal(parseLrc('[offset:+500]\n[00:01.00]a')[0].t, 500);
  assert.equal(plainTitle('Song (feat. X) - 2011 Remaster'), 'Song');
  assert.equal(plainTitle('Song - Skrillex Remix'), 'Song - Skrillex Remix');

  const store = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; } };
  const track = { uri: 'spotify:track:1', name: 'Song - Remastered', artists: 'A, B', album: 'C', duration: 200000 };
  const calls = [];
  const fetcher = async (u) => {
    calls.push(u);
    if (u.includes('/get?')) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => [{ duration: 240, syncedLyrics: '[00:01.00]wrong' }, { duration: 201, syncedLyrics: '[00:01.00]right' }] };
  };
  const a = new Lyrics({ store, fetcher });
  await a.load(track);
  assert.equal(a.at(1500).text, 'right');
  assert.equal(a.at(60000).text, '');
  await new Lyrics({ store, fetcher }).load(track);
  assert.equal(calls.length, 2, 'a remembered song is not looked up again');

  // A slow answer for the last song must not land on the new one.
  let release;
  const slow = new Lyrics({ store: { ...store, d: {} }, fetcher: () => new Promise((r) => (release = r)) });
  const p = slow.load(track);
  slow.load({ ...track, uri: 'spotify:episode:2' });
  release({ ok: true, status: 200, json: async () => ({ syncedLyrics: '[00:00.00]late' }) });
  await p;
  assert.equal(slow.lines, null);
  // Told to wait: ask nobody until then.
  let n = 0;
  const busy = new Lyrics({ store: { ...store, d: {} }, fetcher: async () => (n++, { ok: false, status: 429, headers: { get: () => '60' } }) });
  await busy.load(track);
  await busy.load(track);
  assert.deepEqual([n, busy.state], [1, 'error']);
});

test('show: pins beat Auto show, and your own setup comes back', async () => {
  const { Show } = await import('../web/js/show.js');
  const store = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; }, removeItem(k) { delete this.d[k]; } };
  let screen = { id: 'mine' };
  const s = new Show({ store, random: () => 0, snapshot: () => screen, apply: (t) => (screen = t.values.id ? t.values : { id: t.name }) });
  s.setPin('list', 's:shockwave', 'Gym', 'playlist');
  s.setPin('song', 's:thedrop', 'Song', 'song');
  s.music('a', 'other', 0);
  assert.equal(screen.id, 'mine');
  s.music('b', 'list', 1);
  assert.equal(screen.id, 'Shockwave');
  screen = { id: 'tweaked' };
  s.music('c', 'list', 2);
  assert.equal(screen.id, 'tweaked', 'the next song of the same playlist leaves it alone');
  s.music('song', 'list', 3);
  assert.equal(screen.id, 'The Drop');
  s.music('a', 'other', 4);
  assert.equal(screen.id, 'mine');
  // Auto show: a drop soon, a hit when it is time, and nothing while a pin is in charge or the music is stopped.
  s.start(10);
  const first = screen.id;
  assert.notEqual(first, 'mine');
  const on = { fired: true, hit: 0, playing: true };
  s.tick(12, 40, on);
  assert.equal(screen.id, first);
  s.tick(25, 40, { ...on, playing: false });
  assert.equal(screen.id, first);
  s.tick(25, 40, on);
  assert.notEqual(screen.id, first);
  const second = screen.id;
  s.tick(60, 40, { fired: false, hit: 0.9, playing: true });
  assert.equal(screen.id, second);
  s.tick(66, 40, { fired: false, hit: 0.9, playing: true });
  assert.notEqual(screen.id, second);
  s.music('song', 'list', 70);
  s.tick(500, 40, on);
  assert.equal(screen.id, 'The Drop');
  s.stop();
  assert.equal(screen.id, 'The Drop');
  s.music('a', 'x', 501);
  assert.equal(screen.id, 'mine');
  // The setup to go back to survives a reload.
  s.start(600);
  const again = new Show({ store, random: () => 0, snapshot: () => screen, apply: (t) => (screen = t.values.id ? t.values : { id: t.name }) });
  again.start(0);
  again.stop();
  assert.equal(screen.id, 'mine');
  again.music('song', 'x', 1);
  const third = new Show({ store, snapshot: () => screen, apply: (t) => (screen = t.values.id ? t.values : { id: t.name }) });
  third.music('a', 'x', 2);
  assert.equal(screen.id, 'mine');
});

test('hits: drums fire, held notes that shimmer do not', async () => {
  const { AudioInput } = await import('../web/js/audio.js');
  const { fft } = await import('../web/js/spectrum.js');
  const realNow = performance.now, N = 2048, SR = 48000, SECS = 12;
  let now = 0, seed = 5;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  performance.now = () => now * 1000;
  try {
    // A stand-in for the browser's analyser: Blackman window, smoothing, decibels as bytes.
    const count = (x) => {
      const a = new AudioInput(new SignalBuffer()), re = new Float32Array(4096), im = new Float32Array(4096), sm = new Float32Array(N / 2);
      a.ctx = { sampleRate: SR };
      a.freq = new Uint8Array(N / 2);
      a.nodes = { an: { fftSize: N, getByteFrequencyData(f) {
        const from = Math.floor(now * SR) - N;
        re.fill(0);
        im.fill(0);
        for (let i = 0; i < N; i++) re[i] = (x[from + i] || 0) * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / N) + 0.08 * Math.cos((4 * Math.PI * i) / N));
        fft(re, im);
        for (let k = 0; k < N / 2; k++) {
          sm[k] = 0.25 * sm[k] + (0.75 * Math.hypot(re[k * 2], im[k * 2])) / N;
          f[k] = Math.max(0, Math.min(255, (255 / 70) * (20 * Math.log10(sm[k] + 1e-20) + 100)));
        }
      } } };
      let hits = 0;
      for (let i = 0; i < 60 * SECS; i++) {
        now = i / 60;
        if (a.update(1 / 60, 0.5).hit > 0 && now > 2) hits++;
      }
      return hits;
    };
    const make = (f) => Float32Array.from({ length: SR * SECS }, (_, i) => f(i / SR));
    const kick = (gap) => make((t) => 0.6 * Math.sin(6.2832 * (50 * (t % gap) + (1 - Math.exp(-(t % gap) * 40)) * 2.5)) * Math.exp(-(t % gap) * 14));
    assert.ok(Math.abs(count(kick(0.5)) - 20) <= 1);
    assert.ok(Math.abs(count(kick(0.2)) - 50) <= 2, 'fast drums');
    // Slow piano chords, held: each note is three strings slightly out of tune, so its partials beat.
    const parts = [];
    for (const [at, root] of [[0, 65.4], [2.4, 55], [4.8, 87.3], [7.2, 98]])
      for (const [hz, v] of [[root, 0.2], [root * 3, 0.1], [root * 5, 0.09]])
        for (let p = 1; p < 9; p++) for (const d of [-0.9, 0.35, 1.1]) parts.push([hz * p * Math.sqrt(1 + 0.0004 * p * p) + d * (0.35 + 0.12 * p), (v * 0.33) / p ** 1.25, rnd() * 6, 0.45 + (0.28 * p * hz) / 260, at]);
    const held = count(make((t) => parts.reduce((sum, [f, a, ph, dec, at]) => (t < at ? sum : sum + a * Math.min(1, (t - at) / 0.004) * Math.exp((at - t) * dec) * Math.sin(6.2832 * f * (t - at) + ph)), 0)));
    assert.ok(held >= 3 && held <= 5, `3 new chords fired ${held} hits`);
  } finally {
    performance.now = realNow;
  }
});

test('clips: start on a key frame after any gap, with sound only when it is unbroken', async () => {
  const { cutClip } = await import('../web/js/clip.js');
  const frame = (t, key) => ({ t, key, data: new Uint8Array(10) });
  const video = [], audio = [];
  for (let i = 0; i < 60 * 20; i++) if (i < 300 || i > 420) video.push(frame((i * 1e6) / 60, i % 60 === 0));
  for (let i = 0; i < 940; i++) audio.push({ t: (i * 1024e6) / 48000, key: true, data: new Uint8Array(5) });
  const read = async (blob) => {
    const b = Buffer.from(await blob.arrayBuffer()), out = { tracks: 0, bytes: b.length };
    const walk = (from, to) => {
      for (let p = from; p < to; ) {
        const n = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8);
        assert.ok(n >= 8 && p + n <= to, `${type} box fits`);
        if (type === 'trak') out.tracks++;
        if (type === 'stsz') (out.sizes ??= []).push(b.readUInt32BE(p + 16));
        if (type === 'stco') (out.offsets ??= []).push(b.readUInt32BE(p + 16));
        if (type === 'mdat') out.mdat = p + 8;
        if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) walk(p + 8, p + n);
        p += n;
      }
    };
    walk(0, b.length);
    return out;
  };
  const opts = { width: 1920, height: 1080, avcC: new Uint8Array([1, 2]), audioCodec: 'aac', audioConfig: new Uint8Array([17, 144]), rate: 48000 };
  const a = await read(cutClip({ video, audio, ...opts }));
  assert.equal(a.tracks, 2);
  assert.equal(a.sizes[0], 720, 'from the first key frame after the gap');
  assert.deepEqual(a.offsets, [a.mdat, a.mdat + 7200]);
  const b = await read(cutClip({ video, audio: audio.filter((_, i) => i < 600 || i > 620), ...opts }));
  assert.equal(b.tracks, 1);
  assert.equal(cutClip({ video: [], audio, ...opts }), null);
});

test('QR code: the shape of a known-good one', async () => {
  const { qr } = await import('../web/js/qr.js');
  for (const [len, size] of [[10, 21], [32, 25], [53, 29], [78, 33], [106, 37]]) {
    const m = qr('x'.repeat(len));
    assert.equal(m.length, size);
    assert.ok(m.every((r) => r.length === size && r.every((v) => typeof v === 'boolean')));
  }
  assert.throws(() => qr('x'.repeat(107)));
});

test('helper: sound arrives, a lost line is found again, stopping is final', async () => {
  const { AudioInput } = await import('../web/js/audio.js');
  const made = [], Real = globalThis.WebSocket, later = globalThis.setTimeout;
  globalThis.WebSocket = class { constructor(u) { this.url = u; made.push(this); } close() { this.closed = true; this.onclose?.(); } };
  globalThis.setTimeout = (f) => later(f, 1);
  try {
    const a = new AudioInput(new SignalBuffer());
    const failed = a.helper();
    made[0].onclose();
    await assert.rejects(failed, { name: 'NoHelper' });
    assert.equal(a.active, false);
    const p = a.helper('spotify');
    const live = { data: JSON.stringify({ state: 'live', rate: 48000 }) };
    made[1].onmessage(live);
    await p;
    assert.match(made[1].url, /app=spotify$/);
    const x = new Float32Array(960);
    for (let i = 0; i < 480; i++) (x[2 * i] = 0.5), (x[2 * i + 1] = -0.25);
    made[1].onmessage({ data: x.buffer });
    assert.deepEqual([a.buf.w, a.buf.L(5), a.buf.R(5), a.waiting], [480, 0.5, -0.25, false]);
    made[1].onclose();
    assert.equal(a.waiting, true);
    await new Promise((r) => later(r, 20));
    assert.equal(made.length, 3);
    made[2].onmessage(live);
    assert.equal(a.waiting, false);
    a.detach();
    await new Promise((r) => later(r, 20));
    assert.deepEqual([made.length, a.active], [3, false]);
  } finally {
    globalThis.WebSocket = Real;
    globalThis.setTimeout = later;
  }
});
