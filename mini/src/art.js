// Album art → beam path, using the browser's tracer on a 160×160 downscale.
import { readFile } from 'node:fs/promises';
import jpeg from 'jpeg-js';
import { tracePath } from '../../web/js/trace.js';

export const POINTS = 1500;
const SIZE = 160;
const CACHE_MAX = 30;
const cache = new Map(); // url → Float32Array | null

function boxDownscale({ width, height, data }) {
  const out = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    const y0 = Math.floor((y * height) / SIZE);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / SIZE));
    for (let x = 0; x < SIZE; x++) {
      const x0 = Math.floor((x * width) / SIZE);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / SIZE));
      const sum = [0, 0, 0, 0];
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * width + sx) * 4;
          for (let c = 0; c < 4; c++) sum[c] += data[i + c];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      for (let c = 0; c < 4; c++) out[(y * SIZE + x) * 4 + c] = sum[c] / n;
    }
  }
  return { width: SIZE, height: SIZE, data: out };
}

/** Returns null when the bytes are not a decodable JPEG or have no edges. */
function traceBytes(bytes) {
  try {
    const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 });
    return tracePath(boxDownscale(img), { detail: 0.45, points: POINTS });
  } catch {
    return null;
  }
}

export async function traceFile(file) {
  return traceBytes(await readFile(file));
}

/** Throws on network failure (so the caller can retry); decode failures give null. */
export async function traceUrl(url) {
  if (cache.has(url)) {
    const hit = cache.get(url);
    cache.delete(url);
    cache.set(url, hit);
    return hit;
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`art ${res.status}`);
  const path = traceBytes(Buffer.from(await res.arrayBuffer()));
  cache.set(url, path);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return path;
}
