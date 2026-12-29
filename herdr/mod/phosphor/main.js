// Phosphor now-playing strip for herdr-app: on every tab, under the tab area.
//
// It never talks to Spotify itself. It runs `phosphor-mini` on kanto through
// herdr's own connection (`exec(..., { on })`), which reuses the login made
// there with `phosphor-mini login`. The cover is the Phosphor beam trace of the
// album art, drawn as an SVG by `phosphor-mini svg <url>`.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, machines, spaces, theme, window, checking, appHome, writeTextFile } from "herdr";

const MINI = "/home/dylan/scope/mini/bin/phosphor-mini";
const PHOS = "#7dffaf";
const INK = "#04100a";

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
    if (checking()) return;
    this.poll(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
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
    const visible = window()?.visible !== false;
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
    const rel = `data/phosphor-cover-${id}.svg`;
    try {
      const r = await this.mini(["svg", url]);
      if (r.code !== 0 || !r.stdout.startsWith("<svg")) return void (this.cover = null);
      try {
        await writeTextFile(`${appHome()}/${rel}`, r.stdout, null);
      } catch {
        // Already written for this album on an earlier run: use it as is.
      }
      this.cover = rel;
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

    const art = this.cover
      ? image(this.cover).size(40).flex_none()
      : svg("mods/phosphor/wave.svg").size(18).text_color(t.dim);
    const cover = h_flex().id("cover").size(42).flex_none().items_center().justify_center().rounded(8).bg("#050906")
      .child(playing ? art.loop("opacity", { from: 0.72, to: 1, period: 1800 }) : art);

    return h_flex().id("phosphor-root").size_full().px(10).gap(10).items_center()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(12)
      .child(cover)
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
