// Phosphor now-playing strip for herdr-app: on every tab, under the tab area.
//
// It never talks to Spotify itself. It runs `phosphor-mini` on kanto through
// herdr's own connection (`exec(..., { on })`), which reuses the login made
// there with `phosphor-mini login`. The cover is the Phosphor beam trace of the
// album art, drawn as an SVG by `phosphor-mini svg <url>`.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, machines, spaces, theme, window as hwin, checking, appHome, home } from "herdr";

const MINI = "/home/dylan/scope/mini/bin/phosphor-mini";
const PHOS = "#7dffaf";
const INK = "#04100a";

// The live scope: tap.py (next to this file) captures this PC's speakers with WASAPI loopback and
// serves the latest samples on localhost. It runs from its own venv and quits after 60 s unasked.
const TAP = "http://127.0.0.1:47391/frame";
const TAP_PY = `${home()}/AppData/Local/phosphor-tap/venv/Scripts/pythonw.exe`;
const FPS_MS = 33; // ~30 fps while playing and herdr has focus; every other tick (~15 fps) when it doesn't
const TRAILS = [1, 0.4, 0.16]; // newest first: phosphor afterglow
const SCREEN = "#050906";
const MODES = [
  ["xy", "XY"],
  ["phase", "Phase"],
  ["sweep", "Sweep"],
  ["polar", "Polar"],
  ["cover", "Cover"],
];
const SW = 150, SH = 50; // the screen, inside its 1px bezel
const glow = (a) => PHOS + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, "0");

// The traced cover from `phosphor-mini svg`: one path of M/L points in a -1.25..1.25 box (y already down).
function parseCover(text) {
  const d = /d="([^"]+)"/.exec(text || "")?.[1];
  if (!d) return null;
  const pts = []; // [x, y, jump]
  for (const m of d.matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)) pts.push([+m[2], +m[3], m[1] === "M"]);
  // Thin to ~1500 points: plenty at 50px, and a third of the bridge calls per frame.
  const step = Math.max(1, Math.ceil(pts.length / 1500));
  return pts.filter((p, i) => p[2] || i % step === 0);
}

function clock(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default class Phosphor extends View {
  init(_props, cx) {
    this.state = null; // last /me/player JSON
    this.at = 0; // when it arrived (ms)
    this.msg = "Connecting to kanto…";
    this.cover = null; // "data/phosphor-cover-<id>.svg"
    this.coverFor = null;
    this.barW = 0;
    this.n = 0;
    this.busy = false;
    this.machine = localStorage.getItem("machine"); // "" means this computer
    this.mode = MODES.some(([m]) => m === localStorage.getItem("mode")) ? localStorage.getItem("mode") : "xy";
    this.avgRms = 0.1;
    this.frames = []; // live scope frames, newest first
    this.tapBusy = false;
    this.tapLaunched = 0;
    if (checking()) return;
    this.poll(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.timer.every(FPS_MS, (cx) => this.scopeTick(cx));
  }

  // Live samples only while it is worth drawing them; otherwise drop to the idle beam once.
  scopeTick(cx) {
    const w = hwin();
    // Windows reports visible=false only when minimized; unfocused but on screen still animates.
    const want = !!this.state?.is_playing && w?.visible !== false;
    this.sn = (this.sn || 0) + 1;
    if (want && w?.active === false && this.sn % 2) return;
    if (!want) {
      if (this.frames.length) {
        this.frames = [];
        cx.notify();
      }
      return;
    }
    if (this.tapBusy) return;
    this.tapBusy = true;
    cx.spawn(async (cx) => {
      let f = null;
      try {
        const r = await fetch(TAP);
        f = await r.json();
      } catch {
        this.launchTap();
      }
      this.tapBusy = false;
      // Fresh audio on this PC: draw it. Silent or stale (music playing elsewhere): the idle beam.
      if (f && f.age < 250 && f.rms > 0.0005) {
        this.frames = [f, ...this.frames].slice(0, TRAILS.length);
        cx.notify();
      } else if (this.frames.length) {
        this.frames = [];
        cx.notify();
      }
    });
  }

  launchTap() {
    if (Date.now() - this.tapLaunched < 30000) return;
    this.tapLaunched = Date.now();
    const py = `${appHome()}/mods/phosphor/tap.py`.replace(/\//g, "\\");
    const cmd = `Start-Process -WindowStyle Hidden -FilePath '${TAP_PY.replace(/\//g, "\\")}' -ArgumentList '"${py}"'`;
    exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { on: null, timeout: 15000 }).catch(() => {});
  }

  // Where phosphor-mini lives: the remembered machine, else anything named like kanto, else others.
  candidates() {
    const names = new Set();
    for (const m of machines()) if (m.name) names.add(m.name);
    for (const s of spaces()) if (s.machine) names.add(s.machine);
    const all = [...names].sort((a, b) => (/kanto/i.test(b) ? 1 : 0) - (/kanto/i.test(a) ? 1 : 0));
    const out = [];
    if (this.machine !== null) out.push(this.machine === "" ? null : this.machine);
    for (const n of all) if (!out.includes(n)) out.push(n);
    if (!out.includes(null)) out.push(null);
    return out;
  }

  async mini(args) {
    let last = null;
    for (const on of this.candidates()) {
      try {
        const r = await exec(MINI, args, { on, timeout: 15000 });
        if (r.code === 127 || (r.code !== 0 && /command not found|No such file or directory|cannot find the path/i.test(r.stderr))) {
          last = r;
          continue;
        }
        const key = on ?? "";
        if (this.machine !== key) {
          this.machine = key;
          localStorage.setItem("machine", key);
        }
        return r;
      } catch (e) {
        last = { code: -1, stdout: "", stderr: String(e?.message || e) };
      }
    }
    this.machine = null;
    localStorage.removeItem("machine");
    return last || { code: -1, stdout: "", stderr: "no machine" };
  }

  tick(cx) {
    this.n++;
    const visible = hwin()?.visible !== false;
    const playing = !!this.state?.is_playing;
    const every = !visible ? 15 : playing ? 2 : 5;
    if (this.n % every === 0) this.poll(cx);
    else if (visible && playing) cx.notify(); // the clock and the progress bar
  }

  poll(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await this.mini(["json"]);
        if (r.code === 0) {
          const d = JSON.parse(r.stdout || "{}");
          this.state = d && d.item ? d : null;
          this.at = Date.now();
          this.msg = this.state ? null : "Nothing playing";
          await this.loadCover(this.state?.item);
        } else if (/not logged in/i.test(r.stderr)) {
          this.state = null;
          this.msg = "Run `phosphor-mini login` on kanto";
        } else if (this.machine === null) {
          this.state = null;
          this.msg = "Can't reach phosphor-mini on kanto";
        } else {
          this.msg = (r.stderr || "").replace(/^phosphor-mini:\s*/, "").split("\n")[0] || "Spotify error";
        }
      } catch (e) {
        this.msg = String(e?.message || e);
      } finally {
        this.busy = false;
      }
      cx.notify();
    });
  }

  async loadCover(item) {
    const url = item?.album?.images?.[0]?.url || item?.images?.[0]?.url;
    const id = String(item?.album?.id || item?.id || "").replace(/[^A-Za-z0-9]/g, "");
    if (!url || !id) return void (this.cover = null);
    if (this.coverFor === id) return;
    this.coverFor = id;
    try {
      const r = await this.mini(["svg", url]);
      this.cover = r.code === 0 ? parseCover(r.stdout) : null;
    } catch {
      this.cover = null;
    }
  }

  command(cx, what) {
    if (this.state && what === "toggle") {
      // Show it at once; the next poll confirms.
      const now = Date.now();
      this.state.progress_ms = (this.state.progress_ms || 0) + (this.state.is_playing ? now - this.at : 0);
      this.at = now;
      this.state.is_playing = !this.state.is_playing;
    }
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.mini([what]);
      if (r.code !== 0) this.msg = (r.stderr || "").replace(/^phosphor-mini:\s*/, "").split("\n")[0];
      this.poll(cx); // skipped if one is already in flight; the next tick catches up

    });
  }

  button(t, id, icon, onClick, primary = false) {
    const el = h_flex().id(id).flex_none().items_center().justify_center()
      .size(primary ? 30 : 26).rounded(primary ? 15 : 6)
      .on_click((_e, cx) => onClick(cx))
      .child(svg(`mods/phosphor/${icon}.svg`).size(primary ? 15 : 14).text_color(primary ? INK : t.muted));
    return primary ? el.bg(PHOS) : el.hover((s) => s.bg(t.hover));
  }

  setMode(m) {
    this.mode = m;
    localStorage.setItem("mode", m);
  }

  // Trace points for one frame in screen px, or null for the idle beam. Square modes are drawn
  // 1.6x wider than tall so they use the wide screen without turning into a flat scribble.
  trace(f) {
    const cx = SW / 2, cy = SH / 2, R = SH / 2 - 3, sx = R * 1.6;
    const out = [];
    if (this.mode === "xy") {
      const a = f.xy;
      for (let i = 0; i + 1 < a.length; i += 2) out.push([cx + a[i] * sx, cy - a[i + 1] * R]);
    } else if (this.mode === "phase") {
      // The signal against itself 22 samples earlier (11 at the helper's half rate), as in scope.js.
      const m = f.mid, tau = 11;
      for (let i = tau; i < m.length; i++) {
        const m0 = m[i], m1 = m[i - tau];
        out.push([cx + (m0 - m1) * 0.9 * sx, cy - (m0 + m1) * 0.5 * R]);
      }
    } else if (this.mode === "sweep") {
      const a = f.sweep, n = a.length;
      for (let i = 0; i < n; i++) out.push([(i / (n - 1)) * SW, cy - a[i] * R]);
    } else if (this.mode === "polar") {
      const a = f.polar, n = a.length, rot = (Date.now() / 1000) * 0.12, u = (SH / 2 - 2) / 1.2;
      for (let i = 0; i <= n; i++) {
        const v = a[i % n], ang = rot + (i / n) * Math.PI * 2;
        const r = 0.58 + Math.max(-0.5, Math.min(0.62, v * 0.36));
        out.push([cx + r * Math.cos(ang) * u * 1.7, cy + r * Math.sin(ang) * u]);
      }
    }
    return out;
  }

  // The traced album art; with audio it wobbles by the XY signal and pulses on loud moments.
  coverTrace(f) {
    const P = this.cover;
    if (!P) return [];
    const cx = SW / 2, cy = SH / 2, k = SH / 2 - 2;
    let pulse = 1, wob = 0, a = null;
    if (f) {
      this.avgRms = this.avgRms * 0.97 + f.rms * 0.03;
      const beat = Math.max(0, Math.min(1, (f.rms / (this.avgRms || 1e-3) - 1) * 2));
      pulse = 1 + beat * 0.06 + Math.min(1, f.rms * 2) * 0.03;
      wob = 0.07;
      a = f.xy;
    }
    return P.map(([x, y, jump], i) => {
      const j = a ? (i * 2) % a.length : 0;
      return [cx + (x * pulse + (a ? a[j] * wob : 0)) * k, cy + (y * pulse - (a ? a[j + 1] * wob : 0)) * k, jump];
    });
  }

  path(points, width) {
    let b = PathBuilder.stroke(width);
    points.forEach(([x, y, jump], i) => { b = i === 0 || jump ? b.move_to(x, y) : b.line_to(x, y); });
    return b.build();
  }

  screen(t, playing) {
    const live = this.frames.length > 0;
    const layer = (pts, width, alpha) =>
      div().absolute().top(0).left(0).w(SW).h(SH).child(window.paint_path(this.path(pts, width), glow(alpha)));
    let el = div().id("ph-screen").relative().w(SW).h(SH).flex_none().cursor_pointer()
      .on_click((_e, cx) => {
        const i = MODES.findIndex(([m]) => m === this.mode);
        this.setMode(MODES[(i + 1) % MODES.length][0]);
        cx.notify();
      });

    // Graticule: centre cross and faint division ticks, like a scope face.
    el = el.child(div().absolute().top(SH / 2).left(0).w(SW).h(1).bg(glow(0.09)))
      .child(div().absolute().top(0).left(SW / 2).w(1).h(SH).bg(glow(0.09)));
    for (let i = 1; i < 10; i++) if (i !== 5) el = el.child(div().absolute().top(SH / 2 - 2).left((SW * i) / 10).w(1).h(5).bg(glow(0.09)));

    if (this.mode === "cover") {
      const pts = this.coverTrace(live ? this.frames[0] : null);
      if (pts.length) el = el.child(layer(pts, 2.4, 0.22)).child(layer(pts, 0.9, live ? 1 : 0.7));
    } else if (live) {
      this.frames.forEach((f, i) => {
        const pts = this.trace(f);
        if (i === 0) el = el.child(layer(pts, 3, 0.16));
        el = el.child(layer(pts, 1.1, TRAILS[i]));
      });
    } else {
      // Idle beam: where the trace rests with no sound.
      const idle = { xy: [0, 0, 0, 0], mid: new Array(16).fill(0), sweep: [0, 0], polar: new Array(96).fill(0) };
      const pts = this.trace(idle);
      el = this.mode === "xy" || this.mode === "phase"
        ? el.child(div().absolute().top(SH / 2 - 1.5).left(SW / 2 - 1.5).size(3).rounded(1.5).bg(glow(0.5)))
        : el.child(layer(pts, 1.1, 0.3));
    }
    if (playing && !live && this.mode !== "cover")
      el = el.child(div().absolute().bottom(2).right(4).text_size(8.5).text_color(glow(0.45)).child("no audio on this PC"));

    return h_flex().flex_none().p(1).rounded(8).bg(SCREEN).border(1).border_color(glow(0.14)).child(el);
  }

  modes(t) {
    return h_flex().flex_none().p(2).gap(1).rounded(7).border(1).border_color(t.border).children(
      MODES.map(([m, label]) => {
        const on = this.mode === m;
        const pill = h_flex().id(`ph-mode-${m}`).h(20).px(7).items_center().rounded(5).text_size(10.5)
          .text_color(on ? PHOS : t.dim).on_click((_e, cx) => { this.setMode(m); cx.notify(); })
          .child(label);
        return on ? pill.bg(glow(0.14)) : pill.hover((s) => s.bg(t.hover).text_color(t.muted));
      }));
  }

  render() {
    const t = theme();
    const d = this.state;
    const item = d?.item;
    const playing = !!d?.is_playing;
    const dur = item?.duration_ms || 0;
    const pos = Math.min(dur, (d?.progress_ms || 0) + (playing ? Date.now() - this.at : 0));
    const frac = dur ? pos / dur : 0;
    const title = item?.name || this.msg || "Nothing playing";
    const artist = item ? (item.artists || []).map((a) => a.name).join(", ") || item.show?.name || "" : "";
    const device = d?.device ? `${d.device.name}${d.device.volume_percent != null ? ` · ${d.device.volume_percent}%` : ""}` : "";

    return h_flex().id("phosphor-root").size_full().px(6).gap(10).items_center()
      .bg(t.chrome).text_size(12)
      .child(this.screen(t, playing))
      .child(this.modes(t))
      .child(div().w(1).h(28).flex_none().bg(t.border))
      .child(v_flex().w(220).flex_none().gap(1)
        .child(div().truncate().font_semibold().text_color(item ? t.foreground : t.muted).child(title))
        .when(Boolean(artist), (el) => el.child(div().truncate().text_size(11).text_color(t.muted).child(artist)))
        .when(Boolean(item && this.msg), (el) => el.child(div().truncate().text_size(10.5).text_color(t.blocked).child(this.msg))))
      .child(h_flex().flex_none().gap(4).items_center()
        .child(this.button(t, "ph-prev", "prev", (cx) => this.command(cx, "prev")))
        .child(this.button(t, "ph-toggle", playing ? "pause" : "play", (cx) => this.command(cx, "toggle"), true))
        .child(this.button(t, "ph-next", "next", (cx) => this.command(cx, "next"))))
      .child(h_flex().flex_1().gap(8).items_center().text_size(10.5).text_color(t.dim)
        .child(div().flex_none().child(clock(pos)))
        .child(div().id("ph-bar").flex_1().h(4).rounded(2).bg(t.raised).relative()
          .on_size_change((size, cx) => {
            if (Math.abs(this.barW - size.width) > 0.5) {
              this.barW = size.width;
              cx.notify();
            }
          })
          .child(div().absolute().top(0).left(0).h(4).rounded(2).bg(PHOS).w(Math.max(0, this.barW * frac))))
        .child(div().flex_none().child(clock(dur))))
      .when(Boolean(device), (el) => el.child(div().w(150).flex_none().truncate().text_size(10.5).text_color(t.dim).child(device)));
  }
}
