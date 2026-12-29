// Braille oscilloscope: a persistent intensity buffer at dot resolution and a
// beam that walks a 1500-point path.
import { POINTS } from './art.js';

const PERSISTENCE = 0.9; // per frame at 24 fps (0.8 lit only a third of the art in a thin strip)
const SWEEP_SECONDS = 1.1;
const MORPH_SECONDS = 0.9;
const THRESHOLD = 0.12;
const PAUSED_LEVEL = 0.35;
const JUMP = 0.25; // segments longer than this (path units) are pen-up moves
const HEAD_POINTS = 6;

const DARK = [20, 90, 45];
const BRIGHT = [120, 255, 170];
const HEAD = [220, 255, 230];
const LEVELS = 24;
const COLOURS = Array.from({ length: LEVELS }, (_, i) => {
  const t = i / (LEVELS - 1);
  const [r, g, b] = DARK.map((v, c) => Math.round(v + (BRIGHT[c] - v) * t));
  return `\x1b[38;2;${r};${g};${b}m`;
});
const HEAD_COLOUR = `\x1b[38;2;${HEAD.join(';')}m`;

// Braille bit for (column, row) inside a cell.
const BITS = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
];

function lissajous(out, phase) {
  for (let i = 0; i < POINTS; i++) {
    const t = (i / POINTS) * Math.PI * 2;
    out[i * 2] = Math.sin(3 * t + phase);
    out[i * 2 + 1] = Math.sin(2 * t);
  }
}

export class Scope {
  constructor() {
    this.phase = 0;
    this.idle = new Float32Array(POINTS * 2);
    lissajous(this.idle, 0);
    this.target = null; // null → idle figure
    this.path = Float32Array.from(this.idle);
    this.from = new Float32Array(POINTS * 2);
    this.morph = 1;
    this.pos = 0;
    this.head = [];
    this.resize(0, 0);
  }

  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.dw = cols * 2;
    this.dh = rows * 4;
    this.buf = new Float32Array(this.dw * this.dh);
    this.floor = new Float32Array(this.dw * this.dh);
  }

  setPath(path) {
    if (path === this.target) return;
    this.from.set(this.path);
    this.target = path;
    this.morph = 0;
  }

  step(dt, running) {
    if (!this.target && running) {
      this.phase += dt * 0.35;
      lissajous(this.idle, this.phase);
    }
    const to = this.target ?? this.idle;
    if (this.morph < 1) {
      this.morph = Math.min(1, this.morph + dt / MORPH_SECONDS);
      const k = this.morph * this.morph * (3 - 2 * this.morph);
      for (let i = 0; i < to.length; i++) this.path[i] = this.from[i] + (to[i] - this.from[i]) * k;
    } else {
      this.path.set(to);
    }

    const decay = Math.pow(PERSISTENCE, dt * 24);
    for (let i = 0; i < this.buf.length; i++) this.buf[i] *= decay;
    this.head.length = 0;

    if (running) {
      const before = Math.floor(this.pos);
      this.pos += (POINTS * dt) / SWEEP_SECONDS;
      const after = Math.floor(this.pos);
      for (let i = before; i < after; i++) {
        // newer segments within this frame are a touch brighter
        const age = (i - before + 1) / (after - before);
        this.segment(this.buf, i, 0.75 + 0.25 * age, i >= after - HEAD_POINTS);
      }
      this.pos %= POINTS;
    } else {
      this.floor.fill(0);
      for (let i = 0; i < POINTS; i++) this.segment(this.floor, i, PAUSED_LEVEL, false);
      for (let i = 0; i < this.buf.length; i++) {
        // lines in the floor do not accumulate past the paused level
        this.buf[i] = Math.max(this.buf[i], Math.min(PAUSED_LEVEL, this.floor[i]));
      }
    }
  }

  /** Rasterise the segment from point i to point i+1 (DDA), adding intensity. */
  segment(buf, i, level, isHead) {
    if (!this.dw || !this.dh) return;
    const p = this.path;
    const a = (i % POINTS) * 2;
    const b = ((i + 1) % POINTS) * 2;
    const size = Math.min(this.dw, this.dh) - 1;
    const ox = (this.dw - 1 - size) / 2;
    const oy = (this.dh - 1 - size) / 2;
    const k = size / 2.4;
    const x0 = ox + (p[a] + 1.2) * k;
    const y0 = oy + (1.2 - p[a + 1]) * k;
    const x1 = ox + (p[b] + 1.2) * k;
    const y1 = oy + (1.2 - p[b + 1]) * k;
    if (Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1]) > JUMP) {
      level *= 0.15;
      isHead = false;
    }
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let s = 1; s <= n; s++) {
      const x = Math.round(x0 + ((x1 - x0) * s) / n);
      const y = Math.round(y0 + ((y1 - y0) * s) / n);
      if (x < 0 || y < 0 || x >= this.dw || y >= this.dh) continue;
      const d = y * this.dw + x;
      buf[d] = Math.min(1, buf[d] + level);
      if (isHead) this.head.push(d);
    }
  }

  /** One ANSI string per cell row, each exactly `cols` cells wide. */
  render() {
    const headCells = new Set();
    for (const d of this.head) {
      const x = d % this.dw;
      const y = (d - x) / this.dw;
      headCells.add((y >> 2) * this.cols + (x >> 1));
    }
    const lines = [];
    for (let row = 0; row < this.rows; row++) {
      let line = '';
      let colour = '';
      for (let col = 0; col < this.cols; col++) {
        let bits = 0;
        let max = 0;
        for (let dx = 0; dx < 2; dx++) {
          for (let dy = 0; dy < 4; dy++) {
            const v = this.buf[(row * 4 + dy) * this.dw + col * 2 + dx];
            if (v > THRESHOLD) {
              bits |= BITS[dx][dy];
              if (v > max) max = v;
            }
          }
        }
        if (!bits) {
          line += ' ';
          continue;
        }
        const level = Math.round(((max - THRESHOLD) / (1 - THRESHOLD)) * (LEVELS - 1));
        const next = headCells.has(row * this.cols + col) ? HEAD_COLOUR : COLOURS[level];
        if (next !== colour) line += colour = next;
        line += String.fromCharCode(0x2800 + bits);
      }
      lines.push(`${line}\x1b[0m`);
    }
    return lines;
  }
}
